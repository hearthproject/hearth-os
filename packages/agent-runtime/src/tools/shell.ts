import { assertReadable, assertSafeCommand, intArg, isTestCommand, MAX_SHELL_OUTPUT_CHARS, objectArgs, optionalStringArg, resolveSafe, shellEffectForArgs, stringArg, stringRecord } from "./shared.ts";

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


export const shellTool: AgentTool = {
  definition: {
    name: "shell",
    description: "Run a shell command in the workspace. Use background=true for servers, watchers and long builds; use shell_output to inspect and shell_kill to stop. Foreground timeouts are migrated to a background session instead of being killed.",
    effectForArgs: (args) => shellEffectForArgs(args),
    executionMode: "sequential",
    timeoutMs: 10 * 60_000,
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "要运行的命令" },
        cwd: { type: "string", description: "工作目录，默认为工作区根目录" },
        timeoutMs: { type: "number", description: "前台等待超时，默认 120000；超时后进程转后台，不会被杀掉" },
        yieldMs: { type: "number", description: "前台等待多少毫秒后返回增量输出，默认等待到退出或超时" },
        background: { type: "boolean", description: "立即后台启动，返回 sessionId" },
        env: { type: "object", description: "附加环境变量", additionalProperties: { type: "string" } },
        stdin: { type: "string", description: "写入 stdin（PTY 会话保持打开，可用 shell_input 继续输入）" },
        pty: { type: "boolean", description: "分配交互式 ConPTY 控制台；适合 REPL、需要按键/回显的交互命令" },
        cols: { type: "number", description: "PTY 列数，默认 120，范围 20-400" },
        rows: { type: "number", description: "PTY 行数，默认 30，范围 5-200" }
      },
      required: ["command"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const command = stringArg(args, "command");
    const declaredEffect = shellEffectForArgs(input);
    const networkAllowed = context.permissions.fullAccess === true || context.permissions.networkMode === "open" || context.permissions.networkHosts.length > 0;
    assertSafeCommand(command, networkAllowed);
    const policy = commandPolicyIssue(command, { fullAccess: context.fullAccess === true, planMode: context.mode === "plan" });
    if (policy) throw new Error(policy);
    const cwd = resolveSafe(optionalStringArg(args, "cwd") ?? ".", context.workspaceRoot, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    assertReadable(cwd, context.permissions.readRoots, context.permissions.fullAccess ?? false);
    const env = stringRecord(args.env);
    const stdin = optionalStringArg(args, "stdin");
    const pty = args.pty === true
      ? { cols: intArg(args, "cols", 120), rows: intArg(args, "rows", 30) }
      : undefined;
    const sandbox = context.sandbox;
    const unsafeNoSandbox = !sandbox && context.permissions.sandboxMode === "danger-full-access";
    if (!sandbox && !unsafeNoSandbox) throw new Error("native shell 缺少沙箱配置；请检查任务执行策略");
    const shellOptions = {
      command,
      cwd,
      outDir: context.outDir,
      ...(env ? { env } : {}),
      ...(stdin !== undefined ? { stdin } : {}),
      ...(pty ? { pty } : {}),
      ...(context.backgroundTasks ? { backgroundTasks: context.backgroundTasks } : {}),
      ...(context.taskId ? { taskId: context.taskId } : {}),
      ...(context.runId ? { runId: context.runId } : {}),
      ...(sandbox ? { sandbox } : {}),
      ...(unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
      onStarted: ({ sessionId }: { sessionId: string }) => {
        startActiveWork(context.state, { id: sessionId, kind: "shell", label: command });
      },
      onExit: ({ sessionId, exitCode }: { sessionId: string; exitCode: number | null }) => {
        finishActiveWork(context.state, sessionId, exitCode === 0 ? "completed" : "failed", exitCode);
      }
    };
    if (args.background === true) {
      const started = await startShellSession(shellOptions);
      recordCommand(context.state, command, null, isTestCommand(command));
      return {
        content: `已在后台启动：${command}\nsessionId=${started.sessionId}\noutput=${started.outputPath}${started.sandbox ? `\nsandbox=${started.sandbox.backend}/${started.sandbox.enforcement}` : ""}`,
        metadata: { sessionId: started.sessionId, background: true, fullOutputPath: started.outputPath, ...(started.sandbox ? { sandbox: started.sandbox } : {}) }
      };
    }
    const timeoutMs = Math.min(10 * 60_000, Math.max(1_000, intArg(args, "timeoutMs", 120_000)));
    const yieldMs = Math.min(timeoutMs, Math.max(0, intArg(args, "yieldMs", timeoutMs)));
    const result = await runShellSession({ ...shellOptions, timeoutMs: yieldMs, signal: context.signal });
    recordCommand(context.state, command, result.exitCode, isTestCommand(command));
    const truncated = truncateToolOutput(result.output, { maxChars: MAX_SHELL_OUTPUT_CHARS, maxLines: 240, label: "use shell_output or a narrower command" });
    const fullPath = truncated.truncated ? result.outputPath : undefined;
    const status = result.aborted
      ? "aborted by the run"
      : result.running
        ? `still running in background (session ${result.sessionId}); use shell_output to inspect, shell_kill to stop`
        : `exit ${result.exitCode ?? "unknown"}`;
    const sandboxFailure = result.sandboxFailure;
    // A process that exited cleanly is the receipt for a shell-driven external
    // write (`git push`, `gh pr create`, ...). Without it the ledger can never
    // settle such operations and every successful push would park the run.
    const receipt = declaredEffect === "external_write" && !result.aborted && !result.running && result.exitCode === 0
      ? { kind: "process_exit", exitCode: 0, command, completedAt: new Date().toISOString() }
      : null;
    const failureNote = sandboxFailure === "denied"
      ? "\n\n[SANDBOX_DENIED] 路径不在任务写入范围；请调整项目/任务范围后重新发起任务，不要重试该命令。"
      : sandboxFailure === "runner_failure"
        ? "\n\n[SANDBOX_UNAVAILABLE] Windows ACL runner 失败；任务需要重新发起或检查打包资源。"
        : "";
    return {
      content: `$ ${command}\n${status} (${result.durationMs}ms)\n\n${truncated.content}${failureNote}${fullPath ? `\n\n[full output: ${fullPath.replace(/\\/g, "/")}]` : ""}`,
      isError: result.aborted || (!result.running && (result.exitCode !== 0 || sandboxFailure !== null)),
      metadata: {
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        sessionId: result.sessionId,
        background: result.running,
        ...(result.aborted ? { aborted: true } : {}),
        truncated: truncated.truncated,
        ...(receipt ? { receipt } : {}),
        ...(fullPath ? { fullOutputPath: fullPath } : {}),
        ...(result.sandbox ? { sandbox: result.sandbox } : {}),
        ...(sandboxFailure ? { sandboxFailure } : {})
      }
    };
  }
};

export const shellInputTool: AgentTool = {
  definition: {
    name: "shell_input",
    description: "Type into a running shell session. For PTY sessions this sends keystrokes to the console; appendNewline=false sends raw control characters.",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "shell 返回的 sessionId" },
        input: { type: "string", description: "要写入的文本；可用 \\r 表示回车，\\u0003 表示 Ctrl+C" },
        appendNewline: { type: "boolean", description: "是否在末尾追加回车，默认 true（PTY 发送 \\r）" }
      },
      required: ["sessionId", "input"],
      additionalProperties: false
    }
  },
  async execute(input) {
    const args = objectArgs(input);
    const sessionId = stringArg(args, "sessionId");
    const text = stringArg(args, "input");
    const appendNewline = args.appendNewline !== false;
    const payload = `${text}${appendNewline ? "\r" : ""}`;
    const result = writeShellInput(sessionId, payload);
    if (!result) throw new Error(`找不到 shell session：${sessionId}`);
    return {
      content: `session ${sessionId}: ${result.written > 0 ? `已写入 ${result.written} 字符` : "会话已退出，未写入"}${result.pty ? "（PTY）" : ""}`,
      isError: result.written === 0,
      metadata: { sessionId, written: result.written, running: result.running, pty: result.pty }
    };
  }
};

export const shellResizeTool: AgentTool = {
  definition: {
    name: "shell_resize",
    description: "Resize the console of a running PTY shell session. Plain-pipe sessions are unaffected.",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "shell 返回的 sessionId" },
        cols: { type: "number", description: "列数，20-400" },
        rows: { type: "number", description: "行数，5-200" }
      },
      required: ["sessionId", "cols", "rows"],
      additionalProperties: false
    }
  },
  async execute(input) {
    const args = objectArgs(input);
    const sessionId = stringArg(args, "sessionId");
    const result = resizeShellSession(sessionId, intArg(args, "cols", 120), intArg(args, "rows", 30));
    if (!result) throw new Error(`找不到 shell session：${sessionId}`);
    return {
      content: `session ${sessionId}: ${result.pty ? `已调整到 ${result.cols}x${result.rows}` : "不是 PTY 会话，忽略 resize"}`,
      metadata: { sessionId, cols: result.cols, rows: result.rows, pty: result.pty }
    };
  }
};

export const shellOutputTool: AgentTool = {
  definition: {
    name: "shell_output",
    description: "Read incremental output from a background or still-running shell session.",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "shell 返回的 sessionId" },
        offset: { type: "number", description: "从第几个字符开始读取；默认 0 返回全部缓冲" }
      },
      required: ["sessionId"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const sessionId = stringArg(args, "sessionId");
    const output = shellOutput(sessionId, intArg(args, "offset", 0), context.backgroundTasks);
    if (!output) throw new Error(`找不到 shell session：${sessionId}`);
    const truncated = truncateToolOutput(output.output, { maxChars: MAX_SHELL_OUTPUT_CHARS, maxLines: 240, label: "read with a larger offset or narrower output" });
    if (output.status === "lost") {
      return {
        content: `session ${sessionId}: lost（宿主重启时进程已丢失，没有继续运行）\n\n${truncated.content}`,
        isError: true,
        metadata: { sessionId, background: false, exitCode: output.exitCode, lost: true, truncated: truncated.truncated, ...(output.outputPath ? { fullOutputPath: output.outputPath } : {}) }
      };
    }
    return {
      content: `session ${sessionId}: ${output.running ? "running" : `exit ${output.exitCode ?? "unknown"}`}\n\n${truncated.content}`,
      metadata: { sessionId, background: output.running, exitCode: output.exitCode, truncated: truncated.truncated, ...(output.outputPath ? { fullOutputPath: output.outputPath } : {}) }
    };
  }
};

export const shellWaitTool: AgentTool = {
  definition: {
    name: "shell_wait",
    description: "Wait for a background shell to exit, match output, or time out instead of busy-polling.",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "shell 返回的 sessionId" },
        timeoutSeconds: { type: "number", description: "最长等待秒数，默认 30，最大 600" },
        match: { type: "string", description: "可选的正则或字面文本；出现即提前返回" }
      },
      required: ["sessionId"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const sessionId = stringArg(args, "sessionId");
    const timeoutSeconds = Math.min(600, Math.max(1, intArg(args, "timeoutSeconds", 30)));
    const match = typeof args.match === "string" && args.match.length > 0 ? args.match : undefined;
    const result = await waitShellSession(sessionId, { timeoutMs: timeoutSeconds * 1_000, ...(match ? { match } : {}) }, context.backgroundTasks);
    if (!result) throw new Error(`找不到 shell session：${sessionId}`);
    if (result.status === "lost") {
      const truncated = truncateToolOutput(result.output, { maxChars: MAX_SHELL_OUTPUT_CHARS, maxLines: 240, label: "use shell_output for the full buffer" });
      return {
        content: `session ${sessionId}: lost（宿主重启时进程已丢失，没有继续运行）\n\n${truncated.content}`,
        isError: true,
        metadata: { sessionId, background: false, exitCode: result.exitCode, lost: true, truncated: truncated.truncated, ...(result.outputPath ? { fullOutputPath: result.outputPath } : {}) }
      };
    }
    const status = result.running
      ? result.matched ? "running (match found)" : `running (timeout after ${timeoutSeconds}s)`
      : `exit ${result.exitCode ?? "unknown"}`;
    const truncated = truncateToolOutput(result.output, { maxChars: MAX_SHELL_OUTPUT_CHARS, maxLines: 240, label: "use shell_output for the full buffer" });
    const failureNote = result.sandboxFailure === "denied"
      ? "\n\n[SANDBOX_DENIED] 路径不在任务写入范围；不要重试该命令。"
      : result.sandboxFailure === "runner_failure"
        ? "\n\n[SANDBOX_UNAVAILABLE] Windows ACL runner 失败。"
        : "";
    return {
      content: `session ${sessionId}: ${status}\n\n${truncated.content}${failureNote}`,
      isError: result.sandboxFailure !== null || (!result.running && result.exitCode !== 0),
      metadata: { sessionId, background: result.running, exitCode: result.exitCode, truncated: truncated.truncated, matched: result.matched, timedOut: result.timedOut, ...(result.sandbox ? { sandbox: result.sandbox } : {}), ...(result.sandboxFailure ? { sandboxFailure: result.sandboxFailure } : {}), ...(result.outputPath ? { fullOutputPath: result.outputPath } : {}) }
    };
  }
};

export const shellKillTool: AgentTool = {
  definition: {
    name: "shell_kill",
    description: "Stop a background shell session and its process tree.",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: { sessionId: { type: "string" } },
      required: ["sessionId"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const sessionId = stringArg(args, "sessionId");
    const info = shellSessionInfo(sessionId, context.backgroundTasks);
    if (!info) throw new Error(`找不到 shell session：${sessionId}`);
    if (info.status === "lost") {
      return {
        content: `session ${sessionId} 已在前一次宿主重启时丢失，没有可停止的进程。`,
        metadata: { sessionId, lost: true }
      };
    }
    killShellSession(sessionId, context.backgroundTasks);
    return { content: `已停止 session ${sessionId}（${info.command}）。`, metadata: { sessionId } };
  }
};

