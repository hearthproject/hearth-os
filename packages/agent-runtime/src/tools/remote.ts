import { assertWritable, captureWindowsScreen, hostAllowed, objectArgs, optionalStringArg, resolveSafe, stringArg } from "./shared.ts";

import { exec as execCallback, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import picomatch from "picomatch";
import { RE2JS } from "re2js";
import type { TaskNetworkMode, TaskPermissions } from "@hearth/core";
import type { DocumentBlockInput, SpreadsheetSheetInput } from "../documents.ts";
import type { AgentTool, AgentToolContext, AgentToolResult } from "../types.ts";
import { imagePartFromBuffer, imagePartFromFile } from "../image-parts.ts";
import { fetchWebSnapshot } from "../web-fetch.ts";
import { applyEdit, findEditMatch, normalizeFile, restoreFile } from "../harness/edit-match.ts";
import { omissionPlaceholderError } from "../harness/omission.ts";
import { createMemoryTools } from "../harness/memory.ts";
import { createGoalTools } from "../harness/goal.ts";
import { searchFiles } from "../harness/search.ts";
import { fileReadState, hashContent, rangesCover, recordCommand, recordFileModified, recordFileRead, requireReadBeforeWrite } from "../harness/file-state.ts";
import { recordCreatedFile, recordSnapshotAfterMutation, rewindTool, rewindTurnTool, snapshotBeforeMutation } from "../harness/snapshots.ts";
import { killShellSession, resizeShellSession, runShellSession, shellOutput, shellSessionInfo, startShellSession, waitShellSession, writeShellInput } from "../harness/shell-session.ts";
import { truncateToolOutput, writeFullToolOutput } from "../harness/tool-output.ts";
import { classifyShellCommand, commandPolicyIssue } from "../harness/command-policy.ts";
import { todoReadTool, todoWriteTool } from "../harness/todo.ts";
import { submitPlanTool } from "../harness/plan.ts";
import { diagnosticsTool, runTestsTool } from "../harness/verification.ts";
import { finishActiveWork, runningActiveWork, startActiveWork } from "../harness/active-work.ts";
import { applyToolMetadata } from "../tool-metadata.ts";


export const captureScreenTool: AgentTool = {
  definition: {
    name: "capture_screen",
    description: "截取当前电脑桌面并保存为 PNG。仅支持 Windows，默认保存到输出目录的 desktop.png。",
    parameters: {
      type: "object",
      properties: {
        fileName: { type: "string", description: "输出文件名，必须位于输出目录且以 .png 结尾，默认 desktop.png" }
      },
      additionalProperties: false
    }
  },
  async execute(input, context) {
    if (process.platform !== "win32") throw new Error("桌面截图目前只支持 Windows");
    const args = objectArgs(input);
    const fileName = optionalStringArg(args, "fileName") ?? "desktop.png";
    if (!fileName.toLowerCase().endsWith(".png")) throw new Error("截图文件名必须以 .png 结尾");
    const target = resolveSafe(fileName, context.outDir, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    assertWritable(target, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    mkdirSync(dirname(target), { recursive: true });
    await captureWindowsScreen(target, context.signal);
    const saved = relative(context.outDir, target).replace(/\\/g, "/");
    const part = imagePartFromFile(target, "桌面截图");
    return {
      content: `桌面截图已保存：${saved}`,
      ...(part ? { parts: [part] } : {})
    };
  }
};

export const fetchUrlTool: AgentTool = {
  definition: {
    name: "fetch_url",
    description: "读取一个已授权域名下的网页、文本、RSS 或 JSON API 并返回 Markdown。服务端会校验重定向、DNS 和内网地址；网络默认关闭。优先抓取 RSS、JSON API 或 .md 等结构化来源；只需要概要时传较小的 maxChars。超长结果会自动保存到 tool-results，可用 read_tool_output 分段读取。",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "http 或 https 网址" },
        maxChars: { type: "number", description: "最多返回多少字符，默认不限（上限 200000）；只需要概要时可传较小值" }
      },
      required: ["url"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const url = stringArg(args, "url");
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("只支持 http 或 https 网址");
    const unrestricted = context.permissions.fullAccess === true || context.permissions.networkMode === "open";
    const allowedHosts = unrestricted ? ["*"] : context.permissions.networkHosts;
    if (!hostAllowed(parsed.hostname, allowedHosts)) {
      throw new Error(`域名未授权：${parsed.hostname}`);
    }
    const maxChars = typeof args.maxChars === "number" && Number.isFinite(args.maxChars) ? Math.min(200_000, Math.max(1_000, Math.floor(args.maxChars))) : undefined;
    const cached = readWebCache(context.outDir, parsed.href);
    const snapshot = await fetchWebSnapshot(url, {
      allowedHosts,
      timeoutMs: 30_000,
      signal: context.signal,
      ...(cached ? { ifNoneMatch: cached.etag } : {}),
      ...(maxChars !== undefined ? { maxChars } : {})
    });
    if (snapshot.notModified && cached) {
      const markdown = maxChars !== undefined && cached.markdown.length > maxChars
        ? `${cached.markdown.slice(0, maxChars)}\n\n[内容过长，已截断：原始 ${cached.markdown.length} 字符，返回前 ${maxChars} 字符]`
        : cached.markdown;
      return { content: `# ${cached.title}\n\n来源：${cached.finalUrl}\n（内容自上次抓取后未变化，已使用缓存副本）\n\n${markdown}` };
    }
    if (snapshot.etag && maxChars === undefined) writeWebCache(context.outDir, parsed.href, { etag: snapshot.etag, title: snapshot.title, finalUrl: snapshot.finalUrl, markdown: snapshot.markdown });
    return { content: `# ${snapshot.title}\n\n来源：${snapshot.finalUrl}\n\n${snapshot.markdown}` };
  }
};

interface WebCacheEntry {
  url: string;
  etag: string;
  title: string;
  finalUrl: string;
  markdown: string;
}

function webCachePath(outDir: string, url: string): string {
  return join(outDir, ".hearth", "web-cache", `${createHash("sha256").update(url).digest("hex").slice(0, 16)}.json`);
}

function readWebCache(outDir: string, url: string): WebCacheEntry | null {
  const path = webCachePath(outDir, url);
  if (!existsSync(path)) return null;
  try {
    const entry = JSON.parse(readFileSync(path, "utf8")) as WebCacheEntry;
    return entry.url === url && typeof entry.etag === "string" && typeof entry.markdown === "string" ? entry : null;
  } catch {
    return null;
  }
}

function writeWebCache(outDir: string, url: string, value: Omit<WebCacheEntry, "url">): void {
  const path = webCachePath(outDir, url);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ url, ...value }), "utf8");
}

export const askUserTool: AgentTool = {
  definition: {
    name: "ask_user",
    description: "只有在缺少无法自行合理假设的关键信息时才使用。会暂停任务并等待用户补充。",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "用中文提出一个具体问题" }
      },
      required: ["question"],
      additionalProperties: false
    }
  },
  async execute(input) {
    const args = objectArgs(input);
    const question = stringArg(args, "question");
    return { content: `需要用户补充：${question}`, action: "ask_user", question };
  }
};

export const finishTaskTool: AgentTool = {
  definition: {
    name: "finish_task",
    description: "任务真正完成时调用。summary 是写给用户看的 Markdown 结果：先结论，再用短标题、列表或表格组织，避免整段连续文字；outputs 列出已生成的产物相对路径。",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "面向用户的完成结果，简洁说明完成了什么" },
        outputs: { type: "array", items: { type: "string" }, description: "产物文件路径列表" }
      },
      required: ["summary"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const active = runningActiveWork(context.state);
    if (active.length > 0) {
      throw new Error([
        "还有后台工作未结束，不能调用 finish_task。",
        ...active.map((work) => `- ${work.kind} ${work.id}${work.label ? `：${work.label}` : ""}`),
        "请先用 shell_wait / shell_kill / agent_wait / agent_kill 处理，或等待它们结束。"
      ].join("\n"));
    }
    const args = objectArgs(input);
    const summary = stringArg(args, "summary");
    const outputs = Array.isArray(args.outputs) ? args.outputs.filter((item): item is string => typeof item === "string") : [];
    return { content: summary, action: "finish", summary, outputs };
  }
};

