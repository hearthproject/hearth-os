import { applyHunk, assertWritable, commitFileChanges, countOccurrences, documentBlocksArg, objectArgs, optionalStringArg, parsePatch, previewDiff, resolveSafe, spreadsheetSheetsArg, stringArg, writeFileAtomic } from "./shared.ts";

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


export const writeFileTool: AgentTool = {
  definition: {
    name: "write_file",
    description: "在授权目录内创建或覆盖一个文本文件。创建用户需要的最终产物时使用。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "文件路径，相对于工作区根目录" },
        content: { type: "string", description: "完整文件内容" },
        overwrite: { type: "boolean", description: "已存在且未读取的文件必须显式覆盖；默认 false" }
      },
      required: ["path", "content"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const path = stringArg(args, "path");
    const content = stringArg(args, "content", true);
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    assertWritable(target, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    const existed = existsSync(target);
    if (existed && args.overwrite !== true) {
      const issue = requireReadBeforeWrite(context, target);
      if (issue) throw new Error(issue);
    }
    const snapshotId = existed ? snapshotBeforeMutation(context, target) : null;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
    recordFileModified(context.state, target, content);
    if (snapshotId) recordSnapshotAfterMutation(context, target, snapshotId);
    else recordCreatedFile(context, target, !existed);
    return {
      content: `已写入 ${relative(context.workspaceRoot, target).replace(/\\/g, "/")}（${Buffer.byteLength(content)} 字节）`,
      metadata: { filesChanged: [relative(context.workspaceRoot, target).replace(/\\/g, "/")], ...(snapshotId ? { snapshotId } : {}) }
    };
  }
};

export const writeSpreadsheetTool: AgentTool = {
  definition: {
    name: "write_spreadsheet",
    description: "生成 XLSX 表格。每个工作表提供名称和二维行数据，第一行作为表头并加粗。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "输出 .xlsx 路径，相对于工作区根目录" },
        sheets: {
          type: "array",
          description: "工作表列表",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "工作表名称" },
              rows: {
                type: "array",
                items: { type: "array", items: { type: ["string", "number", "boolean", "null"] } }
              }
            },
            required: ["name", "rows"],
            additionalProperties: false
          }
        }
      },
      required: ["path", "sheets"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const path = stringArg(args, "path");
    if (!path.toLowerCase().endsWith(".xlsx")) throw new Error("表格输出必须使用 .xlsx 扩展名");
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    assertWritable(target, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    const { writeSpreadsheetBytes } = await import("../documents.ts");
    const bytes = await writeSpreadsheetBytes(spreadsheetSheetsArg(args.sheets));
    writeFileAtomic(target, bytes);
    return { content: `已生成表格 ${relative(context.workspaceRoot, target).replace(/\\/g, "/")}（${bytes.byteLength} 字节）` };
  }
};

export const writeDocumentTool: AgentTool = {
  definition: {
    name: "write_document",
    description: "生成 DOCX 文档。支持标题、段落、项目符号和编号列表；标题层级为 1-6。",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "输出 .docx 路径，相对于工作区根目录" },
        title: { type: "string", description: "文档标题" },
        blocks: {
          type: "array",
          description: "文档段落列表",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["heading", "paragraph", "bullet", "numbered"] },
              text: { type: "string" },
              level: { type: "number", description: "标题或列表层级" }
            },
            required: ["type", "text"],
            additionalProperties: false
          }
        }
      },
      required: ["path", "blocks"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const path = stringArg(args, "path");
    if (!path.toLowerCase().endsWith(".docx")) throw new Error("文档输出必须使用 .docx 扩展名");
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    assertWritable(target, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    const { writeDocumentBytes } = await import("../documents.ts");
    const bytes = await writeDocumentBytes(optionalStringArg(args, "title") ?? null, documentBlocksArg(args.blocks));
    writeFileAtomic(target, bytes);
    return { content: `已生成文档 ${relative(context.workspaceRoot, target).replace(/\\/g, "/")}（${bytes.byteLength} 字节）` };
  }
};

export const editFileTool: AgentTool = {
  definition: {
    name: "edit_file",
    description: "Edit a text file with one or more replacements. Matching tolerates CRLF, indentation and minor whitespace drift; all edits are atomic and the original is snapshotted.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "文件路径，相对于工作区根目录" },
        oldText: { type: "string", description: "要被替换的原文（单次编辑时使用）" },
        newText: { type: "string", description: "替换后的内容（单次编辑时使用）" },
        edits: {
          type: "array",
          description: "多次替换；按顺序应用，任一失败则全部不写盘",
          items: {
            type: "object",
            properties: {
              oldText: { type: "string" },
              newText: { type: "string" },
              replaceAll: { type: "boolean" }
            },
            required: ["oldText", "newText"],
            additionalProperties: false
          }
        },
        replaceAll: { type: "boolean", description: "单次编辑时替换所有精确匹配" },
        dryRun: { type: "boolean", description: "只返回差异预览，不修改文件" },
        expectedHash: { type: "string", description: "可选：读取时的内容哈希前缀；文件已被外部修改时拒绝" }
      },
      required: ["path"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const path = stringArg(args, "path");
    const target = resolveSafe(path, context.workspaceRoot, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    assertWritable(target, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
    if (!existsSync(target)) throw new Error(`文件不存在：${path}`);
    const issue = requireReadBeforeWrite(context, target);
    if (issue) throw new Error(issue);
    const raw = readFileSync(target, "utf8");
    if (typeof args.expectedHash === "string" && args.expectedHash && !hashContent(raw).startsWith(args.expectedHash)) {
      throw new Error(`文件内容与 expectedHash 不匹配，可能已被外部修改：${path}`);
    }
    const normalized = normalizeFile(raw);
    const edits = editRequests(args);
    if (edits.length === 0) throw new Error("没有提供 oldText/newText 或 edits");
    let next = normalized.text;
    let applied = 0;
    for (const edit of edits) {
      const placeholderIssue = omissionPlaceholderError(edit.oldText);
      if (placeholderIssue) throw new Error(placeholderIssue);
      if (edit.replaceAll) {
        const count = countOccurrences(next, edit.oldText);
        if (count === 0) throw new Error(editFailure(next, edit.oldText));
        next = next.split(edit.oldText).join(edit.newText.replace(/\r\n/g, "\n"));
        applied += count;
        continue;
      }
      const match = findEditMatch(next, edit.oldText);
      if (!("start" in match)) throw new Error(match.error);
      next = applyEdit(next, match, edit.newText);
      applied += 1;
    }
    const nextRaw = restoreFile({ ...normalized, text: next });
    const diff = previewDiff(path, raw, nextRaw);
    if (args.dryRun === true) return { content: `差异预览（未写入）：\n${diff}` };
    const snapshotId = snapshotBeforeMutation(context, target);
    writeFileAtomic(target, nextRaw);
    recordFileModified(context.state, target, nextRaw);
    if (snapshotId) recordSnapshotAfterMutation(context, target, snapshotId);
    const relativePath = relative(context.workspaceRoot, target).replace(/\\/g, "/");
    return {
      content: `已更新 ${relativePath}（${applied} 处）\n${diff}`,
      metadata: {
        filesChanged: [relativePath],
        diff,
        ...(snapshotId ? { snapshotId } : {})
      }
    };
  }
};

function editRequests(args: Record<string, unknown>): Array<{ oldText: string; newText: string; replaceAll: boolean }> {
  const edits: Array<{ oldText: string; newText: string; replaceAll: boolean }> = [];
  if (Array.isArray(args.edits)) {
    for (const value of args.edits) {
      if (!value || typeof value !== "object") continue;
      const record = value as Record<string, unknown>;
      if (typeof record.oldText !== "string" || typeof record.newText !== "string") continue;
      edits.push({ oldText: record.oldText, newText: record.newText, replaceAll: record.replaceAll === true });
    }
    return edits;
  }
  if (typeof args.oldText === "string" && typeof args.newText === "string") {
    edits.push({ oldText: args.oldText, newText: args.newText, replaceAll: args.replaceAll === true });
  }
  return edits;
}

function editFailure(content: string, oldText: string): string {
  const match = findEditMatch(content, oldText);
  return "start" in match ? "没有唯一匹配" : match.error;
}

export function missingPathError(path: string, target: string, workspaceRoot: string): string {
  const suggestions: string[] = [];
  try {
    const directory = dirname(target);
    const wanted = basename(target).toLowerCase();
    const wantedStem = basename(target, extname(target)).toLowerCase();
    for (const name of readdirSync(directory)) {
      const candidate = name.toLowerCase();
      const stem = basename(name, extname(name)).toLowerCase();
      if (candidate === wanted || editDistance(wanted, candidate) <= 2 || (wantedStem.length >= 3 && stem === wantedStem)) {
        suggestions.push(relative(workspaceRoot, join(directory, name)).replace(/\\/g, "/"));
      }
    }
  } catch {
    // The parent may not exist; fall through to the generic hint.
  }
  if (suggestions.length > 0) {
    return `文件不存在：${path}。是否想找：${[...new Set(suggestions)].slice(0, 5).join("、")}？`;
  }
  return `文件不存在：${path}。请先用 list_files 或 glob 确认工作区内的真实路径，不要猜测文件名。`;
}

function editDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;
  let previous = Array.from({ length: right.length + 1 }, (_value, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      current[column] = Math.min(
        (current[column - 1] ?? 0) + 1,
        (previous[column] ?? 0) + 1,
        (previous[column - 1] ?? 0) + cost
      );
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

export function looksBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, 4_096);
  if (sample.length === 0) return false;
  if (sample.includes(0)) return true;
  let control = 0;
  for (const byte of sample) {
    if (byte < 7 || (byte > 13 && byte < 32)) control += 1;
  }
  return control / sample.length > 0.3;
}

export const applyPatchTool: AgentTool = {
  definition: {
    name: "apply_patch",
    description: "按补丁格式修改一个或多个文本文件。支持 *** Update File、*** Move to、*** Add File、*** Delete File；全部操作预校验通过后才原子提交。",
    parameters: {
      type: "object",
      properties: {
        patch: { type: "string", description: "补丁正文；行首用 + / - / 空格表示新增、删除和上下文" },
        dryRun: { type: "boolean", description: "只返回差异预览，不修改文件" }
      },
      required: ["patch"],
      additionalProperties: false
    }
  },
  async execute(input, context) {
    const args = objectArgs(input);
    const patch = stringArg(args, "patch", true);
    const operations = parsePatch(patch);
    if (operations.length === 0) throw new Error("补丁没有包含任何文件操作");
    const current = new Map<string, string | null>();
    const originals = new Map<string, string | null>();
    const readState = (target: string, displayPath: string): string | null => {
      if (!current.has(target)) {
        let value: string | null = null;
        if (existsSync(target)) {
          const stat = lstatSync(target);
          if (!stat.isFile()) throw new Error(`不是普通文件：${displayPath}`);
          value = readFileSync(target, "utf8");
        }
        current.set(target, value);
        originals.set(target, value);
      }
      return current.get(target) ?? null;
    };
    const writeState = (target: string, content: string): void => {
      readState(target, target);
      current.set(target, content);
    };
    for (const operation of operations) {
      const target = resolveSafe(operation.path, context.workspaceRoot, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
      assertWritable(target, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
      if (operation.type === "add") {
        if (readState(target, operation.path) !== null) throw new Error(`文件已存在，不能重复添加：${operation.path}`);
        writeState(target, operation.content);
        continue;
      }
      if (operation.type === "delete") {
        if (readState(target, operation.path) === null) throw new Error(`文件不存在：${operation.path}`);
        current.set(target, null);
        continue;
      }
      const original = readState(target, operation.path);
      if (original === null) throw new Error(`文件不存在：${operation.path}`);
      const issue = requireReadBeforeWrite(context, target);
      if (issue) throw new Error(issue);
      let content = original;
      for (const hunk of operation.hunks) content = applyHunk(content, hunk);
      if (operation.moveTo) {
        const destination = resolveSafe(operation.moveTo, context.workspaceRoot, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
        assertWritable(destination, context.permissions.writeRoots, context.permissions.fullAccess ?? false);
        if (readState(destination, operation.moveTo) !== null) throw new Error(`移动目标已存在：${operation.moveTo}`);
        writeState(destination, content);
        current.set(target, null);
      } else {
        current.set(target, content);
      }
    }
    const changes = [...current.entries()]
      .filter(([target, content]) => content !== (originals.get(target) ?? null))
      .map(([target, content]) => ({ target, content, previous: originals.get(target) ?? null }));
    const preview = changes.map((change) => {
      const path = relative(context.workspaceRoot, change.target).replace(/\\/g, "/");
      return previewDiff(path, change.previous ?? "", change.content ?? "");
    }).join("\n");
    if (changes.length === 0) return { content: "补丁没有产生文件变化" };
    if (args.dryRun === true) return { content: `差异预览（未写入，${changes.length} 个文件）：\n${preview}` };
    const snapshotIds: string[] = [];
    const snapshotByTarget = new Map<string, string>();
    for (const change of changes) {
      if (change.previous !== null) {
        const snapshotId = snapshotBeforeMutation(context, change.target);
        if (snapshotId) {
          snapshotIds.push(snapshotId);
          snapshotByTarget.set(change.target, snapshotId);
        }
      }
    }
    commitFileChanges(changes);
    for (const change of changes) {
      recordFileModified(context.state, change.target, change.content ?? "");
      const snapshotId = snapshotByTarget.get(change.target);
      if (snapshotId) recordSnapshotAfterMutation(context, change.target, snapshotId);
      else recordCreatedFile(context, change.target, change.previous === null);
    }
    return {
      content: `补丁已应用，修改 ${changes.length} 个文件\n${preview}`,
      metadata: {
        filesChanged: changes.map((change) => relative(context.workspaceRoot, change.target).replace(/\\/g, "/")),
        diff: preview,
        ...(snapshotIds.length ? { snapshotIds } : {})
      }
    };
  }
};

