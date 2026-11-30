import { looksBinary, missingPathError } from "./write.ts";
import { assertReadable, canonicalPath, intArg, MAX_DOCUMENT_BYTES, MAX_DOCUMENT_OUTPUT_CHARS, MAX_GLOB_RESULTS, MAX_GREP_PATTERN_LENGTH, MAX_READ_BYTES, MAX_SCAN_MS, MAX_SEARCH_RESULTS, objectArgs, optionalStringArg, resolveSafe, stringArg, stringArrayArg, toGlobMatcher, walk, walkFiles } from "./shared.ts";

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


export const readFileTool: AgentTool = {
  definition: {
    name: "read_file",
    description: "读取工作区内一个文本文件的内容。返回带行号的文本，适合查看输入材料、代码和已有产物。",
    executionMode: "parallel",
    effect: "read",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "文件路径，相对于工作区根目录" },
        offset: { type: "number", description: "起始行，从 1 开始" },
        limit: { type: "number", description: "最多读取多少行，默认 400" },
        force: { type: "boolean", description: "即使与上次读取内容相同也重新返回正文" }
      },
      required: ["path"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const path = stringArg(args, "path");
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    assertReadable(target, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    if (!existsSync(target)) throw Object.assign(new Error(missingPathError(path, target, context.workspaceRoot)), { code: "ENOENT", path });
    const stat = lstatSync(target);
    if (!stat.isFile()) throw new Error(`不是普通文件：${path}`);
    if (stat.size > MAX_READ_BYTES) throw new Error(`文件过大，请先用 search_text 定位：${path}`);
    const buffer = readFileSync(target);
    if (looksBinary(buffer)) throw new Error(`文件疑似二进制内容，read_file 只返回文本：${path}。如需解析文档请用 read_document，或先用 list_files 确认路径。`);
    const content = buffer.toString("utf8");
    const lines = content.replace(/\uFEFF/, "").split(/\r?\n/);
    const offset = Math.max(1, intArg(args, "offset", 1));
    const limit = Math.min(2_000, Math.max(1, intArg(args, "limit", 400)));
    const selected = lines.slice(offset - 1, offset - 1 + limit);
    const endLine = offset + selected.length - 1;
    const previous = fileReadState(context, target);
    if (args.force !== true && selected.length > 0 && previous?.hash === hashContent(content) && rangesCover(previous.ranges, offset, endLine)) {
      return {
        content: `${path} 自上次读取后未变化，第 ${offset}-${endLine} 行已在上下文中。如需重新查看正文，请传 force=true；如需其他片段，请调整 offset/limit。`,
        metadata: { unchanged: true }
      };
    }
    recordFileRead(context.state, target, content, selected.length > 0 ? [{ start: offset, end: endLine }] : []);
    const body = selected.map((line, index) => `${offset + index}: ${line}`).join("\n");
    const more = endLine < lines.length ? `\n... 共 ${lines.length} 行，继续读取请调大 offset` : "";
    return { content: body + more, ...(more ? { metadata: { truncated: true } } : {}) };
  }
};

const DESKTOP_ROOT_ENV = "HEARTH_DESKTOP_DIR";

/**
 * Directories the desktop file tool is allowed to read. Defaults to the current
 * user's Desktop (including OneDrive-redirected ones); HEARTH_DESKTOP_DIR may
 * add more roots as a path list.
 */
export function desktopRoots(): string[] {
  const configured = (process.env[DESKTOP_ROOT_ENV] ?? "")
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  if (configured.length > 0) return configured.map((root) => resolve(root));
  const candidates = [
    join(homedir(), "Desktop"),
    join(homedir(), "OneDrive", "Desktop"),
    join(homedir(), "OneDrive", "桌面")
  ];
  const existing = candidates.filter((candidate) => existsSync(candidate));
  return (existing.length > 0 ? existing : [candidates[0]!]).map((root) => resolve(root));
}

/** Resolve a desktop file argument: absolute paths stay, relative ones anchor at the first root. */
export function resolveDesktopFilePath(input: string): string {
  const raw = input.trim().replace(/^"(.*)"$/, "$1");
  const roots = desktopRoots();
  if (isAbsolute(raw)) return resolve(raw);
  return resolve(roots[0] ?? process.cwd(), raw);
}

function samePathOnHost(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function insideHostRoot(root: string, target: string): boolean {
  if (samePathOnHost(root, target)) return true;
  const prefix = process.platform === "win32" ? `${root.toLowerCase()}${sep}` : `${root}${sep}`;
  const candidate = process.platform === "win32" ? target.toLowerCase() : target;
  return candidate.startsWith(prefix);
}

/**
 * Read a file that lives outside the task sandbox (for example on the user's
 * Desktop). The tool is intentionally not bound to `permissions.readRoots`: the
 * server gates it through the approval flow instead.
 */
export const readDesktopFileTool: AgentTool = {
  definition: {
    name: "read_desktop_file",
    description: "读取用户桌面上的文件（任务工作区之外）。只能读取桌面目录内的文件；每次调用都需要用户在对话里批准，被拒绝时不要重试同一路径，请改用用户提供的其他输入或让用户把文件放进工作区。",
    executionMode: "parallel",
    effect: "read",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "桌面文件的绝对路径，或相对桌面根目录的路径" },
        offset: { type: "number", description: "起始行，从 1 开始" },
        limit: { type: "number", description: "最多读取多少行，默认 400，上限 2000" }
      },
      required: ["path"],
      additionalProperties: false
    }
  },
  async execute(input) {
    const args = objectArgs(input);
    const path = stringArg(args, "path");
    const target = resolveDesktopFilePath(path);
    const roots = desktopRoots();
    const realRoots = roots.map((root) => canonicalPath(root));
    const realTarget = canonicalPath(target);
    if (!realRoots.some((root) => insideHostRoot(root, realTarget))) {
      throw new Error(`read_desktop_file 只能读取桌面目录（${roots.join("、")}）下的文件：${target}`);
    }
    const stat = statSync(realTarget);
    if (!stat.isFile()) throw new Error(`不是普通文件：${path}`);
    if (stat.size > MAX_READ_BYTES) throw new Error(`文件过大，请改用更小的文件或只读取片段：${path}`);
    const buffer = readFileSync(realTarget);
    if (looksBinary(buffer)) throw new Error(`文件疑似二进制内容，read_desktop_file 只返回文本：${path}`);
    const content = buffer.toString("utf8");
    const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
    const offset = Math.max(1, intArg(args, "offset", 1));
    const limit = Math.min(2_000, Math.max(1, intArg(args, "limit", 400)));
    const selected = lines.slice(offset - 1, offset - 1 + limit);
    const endLine = offset + selected.length - 1;
    const body = selected.map((line, index) => `${offset + index}: ${line}`).join("\n");
    const more = endLine < lines.length ? `\n... 共 ${lines.length} 行，继续读取请调大 offset` : "";
    return { content: `${realTarget}\n${body}${more}`, ...(more ? { metadata: { truncated: true } } : {}) };
  }
};

export const readToolOutputTool: AgentTool = {
  definition: {
    name: "read_tool_output",
    description: "分段读取被截断的工具完整输出。可传 callId 或 tool-results 目录下的 path；每次最多返回 8000 字符。",
    executionMode: "parallel",
    effect: "read",
    parameters: {
      type: "object",
      properties: {
        callId: { type: "string", description: "产生该输出的 tool call ID" },
        path: { type: "string", description: "完整输出路径，通常由工具结果中的 full output 提示给出" },
        offset: { type: "number", description: "从第几个字符开始，默认 0" },
        limit: { type: "number", description: "最多读取多少字符，默认 8000，上限 16000" }
      },
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const callId = typeof args.callId === "string" ? args.callId.trim() : "";
    const explicitPath = typeof args.path === "string" ? args.path.trim() : "";
    const tracked = callId ? context.state?.toolOutputs?.[callId]?.path : undefined;
    const path = explicitPath || tracked;
    if (!path) throw new Error("read_tool_output 需要 path 或已知的 callId");
    const root = resolve(context.outDir, ".hearth", "tool-results");
    const target = isAbsolute(path) ? resolve(path) : resolve(context.outDir, path);
    const rootKey = root.toLowerCase();
    const targetKey = target.toLowerCase();
    if (targetKey !== rootKey && !targetKey.startsWith(`${rootKey}${sep}`)) {
      throw new Error(`read_tool_output 只能读取 ${root} 下的工具输出`);
    }
    if (!existsSync(target)) throw new Error(`工具输出不存在或已被清理：${path}`);
    const content = readFileSync(target, "utf8");
    const offset = Math.max(0, intArg(args, "offset", 0));
    const limit = Math.min(16_000, Math.max(1, intArg(args, "limit", 8_000)));
    if (offset >= content.length) return { content: `offset ${offset} 已超过总长度 ${content.length}`, metadata: { eof: true, totalChars: content.length } };
    const end = Math.min(content.length, offset + limit);
    const body = content.slice(offset, end);
    return {
      content: `${body}${end < content.length ? `\n... 已读取 ${offset}-${end} / ${content.length} 字符，继续时 offset=${end}` : ""}`,
      metadata: { offset, end, totalChars: content.length, ...(end < content.length ? { truncated: true } : {}) }
    };
  }
};

export const readDocumentTool: AgentTool = {
  definition: {
    name: "read_document",
    description: "读取 PDF、DOCX、XLSX、CSV、JSON、HTML 或文本资料并返回 Markdown。支持页码、工作表和覆盖缺口说明。",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "文件路径，相对于工作区根目录" },
        maxChars: { type: "number", description: "最多返回多少字符，默认 80000，最大 200000" }
      },
      required: ["path"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const path = stringArg(args, "path");
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    assertReadable(target, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    if (!existsSync(target)) throw new Error(`文件不存在：${path}`);
    const stat = lstatSync(target);
    if (!stat.isFile()) throw new Error(`不是普通文件：${path}`);
    if (stat.size > MAX_DOCUMENT_BYTES) throw new Error(`文档过大，最大支持 ${MAX_DOCUMENT_BYTES / 1024 / 1024}MB：${path}`);
    const { extractSourceBytes } = await import("../documents.ts");
    const extracted = await extractSourceBytes(readFileSync(target), basename(target));
    const maxChars = Math.min(MAX_DOCUMENT_OUTPUT_CHARS, Math.max(1_000, intArg(args, "maxChars", 80_000)));
    const markdown = extracted.markdown.length > maxChars
      ? `${extracted.markdown.slice(0, maxChars)}\n\n... 文档内容已截断，请缩小资料范围或分段处理`
      : extracted.markdown;
    const gaps = extracted.coverage.gaps.length > 0 ? `\n覆盖缺口：${extracted.coverage.gaps.join("；")}` : "";
    return { content: `文档：${extracted.title ?? basename(target)}${gaps}\n\n${markdown}` };
  }
};

export const renderPdfPageTool: AgentTool = {
  definition: {
    name: "render_pdf_page",
    description: "把 PDF 的某一页渲染成 PNG 图片，适合扫描件、表格和图表。返回图片和页码信息。",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "PDF 文件路径，相对于工作区根目录" },
        page: { type: "number", description: "页码，从 1 开始，默认 1" },
        maxWidth: { type: "number", description: "渲染最大宽度，默认 1440，最大 2048" }
      },
      required: ["path"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const path = stringArg(args, "path");
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    assertReadable(target, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    if (!existsSync(target)) throw new Error(`文件不存在：${path}`);
    if (extname(target).toLowerCase() !== ".pdf") throw new Error(`不是 PDF 文件：${path}`);
    const stat = lstatSync(target);
    if (!stat.isFile()) throw new Error(`不是普通文件：${path}`);
    if (stat.size > MAX_DOCUMENT_BYTES) throw new Error(`PDF 过大，最大支持 ${MAX_DOCUMENT_BYTES / 1024 / 1024}MB：${path}`);
    const page = Math.max(1, intArg(args, "page", 1));
    const maxWidth = Math.min(2_048, Math.max(480, intArg(args, "maxWidth", 1_440)));
    const { renderPdfPage } = await import("../documents.ts");
    const rendered = await renderPdfPage(readFileSync(target), page, maxWidth);
    const part = imagePartFromBuffer(rendered.buffer, "image/png", `PDF 第 ${rendered.pageNumber} 页`);
    return {
      content: `PDF 第 ${rendered.pageNumber}/${rendered.pageCount} 页已渲染：${rendered.width}×${rendered.height}px`,
      parts: [part],
      metadata: { pdfPage: rendered.pageNumber, pdfPageCount: rendered.pageCount, imageWidth: rendered.width, imageHeight: rendered.height }
    };
  }
};

export const listFilesTool: AgentTool = {
  definition: {
    name: "list_files",
    description: "列出工作区内的文件和目录。用于了解工作区结构，默认跳过依赖和构建目录。",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "起始目录，默认工作区根目录" },
        depth: { type: "number", description: "递归深度，默认 3，最大 6" }
      },
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const path = optionalStringArg(args, "path") ?? ".";
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    assertReadable(target, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    if (!existsSync(target)) throw new Error(`目录不存在：${path}`);
    const depth = Math.min(6, Math.max(1, intArg(args, "depth", 3)));
    const entries: string[] = [];
    walk(target, target, depth, entries);
    return { content: entries.length > 0 ? entries.join("\n") : "（目录为空）" };
  }
};

export const searchTextTool: AgentTool = {
  definition: {
    name: "search_text",
    description: "在工作区文本文件中搜索关键词，返回文件路径、行号和匹配行。",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "要搜索的文字，不区分大小写" },
        path: { type: "string", description: "搜索目录，默认工作区根目录" },
        maxResults: { type: "number", description: "最多返回多少条，默认 50" }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const query = stringArg(args, "query").toLowerCase();
    const path = optionalStringArg(args, "path") ?? ".";
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    assertReadable(target, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    const maxResults = Math.min(MAX_SEARCH_RESULTS, Math.max(1, intArg(args, "maxResults", 50)));
    try {
      const result = searchFiles({
        pattern: stringArg(args, "query"),
        root: context.workspaceRoot,
        path: target,
        literal: true,
        ignoreCase: true,
        maxResults,
        timeoutMs: MAX_SCAN_MS
      });
      if (result.matches.length === 0) return { content: `没有找到包含“${stringArg(args, "query")}”的内容`, metadata: { truncated: result.truncated } };
      const rendered = result.matches.map((match) => `${match.file}:${match.line}: ${match.text}`);
      return {
        content: `${rendered.join("\n")}${result.truncated ? `\n... 已达到 ${maxResults} 条上限` : ""}`,
        metadata: { truncated: result.truncated }
      };
    } catch (error) {
      throw new Error(`搜索失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
};

export const globTool: AgentTool = {
  definition: {
    name: "glob",
    description: "按 glob 模式查找工作区文件，返回相对工作区路径。自动跳过依赖、构建和隐藏目录，适合先定位代码或资料。",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "glob 模式，例如 **/*.ts 或 docs/**/*.md" },
        path: { type: "string", description: "搜索起始目录，默认工作区根目录" },
        maxResults: { type: "number", description: "最多返回多少条，默认 200，最大 500" }
      },
      required: ["pattern"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const pattern = stringArg(args, "pattern");
    if (pattern.length > MAX_GREP_PATTERN_LENGTH) throw new Error(`glob 模式过长，最多 ${MAX_GREP_PATTERN_LENGTH} 个字符`);
    const path = optionalStringArg(args, "path") ?? ".";
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    assertReadable(target, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    if (!existsSync(target)) throw new Error(`路径不存在：${path}`);
    const stat = lstatSync(target);
    if (!stat.isFile() && !stat.isDirectory()) throw new Error(`不是普通文件或目录：${path}`);
    const maxResults = Math.min(MAX_GLOB_RESULTS, Math.max(1, intArg(args, "maxResults", 200)));
    const matcher = toGlobMatcher(pattern);
    const deadline = Date.now() + MAX_SCAN_MS;
    const results: string[] = [];
    walkFiles(target, deadline, (file) => {
      const matchPath = stat.isFile() ? basename(file) : relative(target, file).replace(/\\/g, "/");
      if (matcher(matchPath)) {
        results.push(relative(context.workspaceRoot, file).replace(/\\/g, "/"));
      }
      return results.length < maxResults;
    });
    results.sort((left, right) => left.localeCompare(right));
    const suffix = results.length >= maxResults ? `\n... 已达到 ${maxResults} 条上限` : "";
    return { content: results.length > 0 ? `${results.join("\n")}${suffix}` : `没有文件匹配：${pattern}` };
  }
};

export const grepTool: AgentTool = {
  definition: {
    name: "grep",
    description: "用 RE2 兼容正则或字面量搜索工作区文本文件，支持 include/exclude glob 过滤。返回相对工作区路径、行号和匹配行。",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "要搜索的文本或 RE2 正则，不支持反向引用和环视" },
        path: { type: "string", description: "搜索起始目录或文件，默认工作区根目录" },
        mode: { type: "string", enum: ["regex", "literal"], description: "匹配模式，默认 regex" },
        include: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "只搜索匹配这些 glob 的文件" },
        exclude: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "排除匹配这些 glob 的文件" },
        caseSensitive: { type: "boolean", description: "是否区分大小写，默认 false" },
        maxResults: { type: "number", description: "最多返回多少条，默认 50，最大 100" }
      },
      required: ["pattern"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const pattern = stringArg(args, "pattern");
    if (pattern.length > MAX_GREP_PATTERN_LENGTH) throw new Error(`搜索模式过长，最多 ${MAX_GREP_PATTERN_LENGTH} 个字符`);
    const mode = optionalStringArg(args, "mode") ?? "regex";
    if (mode !== "regex" && mode !== "literal") throw new Error(`不支持的匹配模式：${mode}`);
    const path = optionalStringArg(args, "path") ?? ".";
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    assertReadable(target, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    if (!existsSync(target)) throw new Error(`路径不存在：${path}`);
    const stat = lstatSync(target);
    if (!stat.isFile() && !stat.isDirectory()) throw new Error(`不是普通文件或目录：${path}`);
    const includes = stringArrayArg(args, "include");
    const excludes = stringArrayArg(args, "exclude");
    const maxResults = Math.min(MAX_SEARCH_RESULTS, Math.max(1, intArg(args, "maxResults", 50)));
    let result;
    try {
      result = searchFiles({
        pattern,
        root: context.workspaceRoot,
        path: target,
        ...(includes.length ? { include: includes } : {}),
        ...(excludes.length ? { exclude: excludes } : {}),
        literal: mode === "literal",
        ignoreCase: args.caseSensitive !== true,
        maxResults,
        timeoutMs: MAX_SCAN_MS
      });
    } catch (error) {
      throw new Error(`无效的 RE2 正则：${error instanceof Error ? error.message : String(error)}`);
    }
    const rendered = result.matches.map((match) => `${match.file}:${match.line}: ${match.text}`).sort((left, right) => left.localeCompare(right));
    const suffix = result.truncated ? `\n... 已达到 ${maxResults} 条上限（${result.backend}）` : "";
    return {
      content: rendered.length > 0 ? `${rendered.join("\n")}${suffix}` : `没有找到匹配“${pattern}”的内容`,
      metadata: { truncated: result.truncated }
    };
  }
};

