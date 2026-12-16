/**
 * 把执行器上报的一次工具调用折成两段可读文本：
 *
 * 1. 折叠态的一行摘要：`已查找文件内容 "pattern" in D:\repo\src`；
 * 2. 展开态的等宽调用行：`Grep {"output_mode":"content","path":"D:\repo\src"}`。
 *
 * 执行器给出的原文差异很大：native 用中文短句 + 结构化 input，DeepSeek Harness
 * 只给 `调用工具：Grep` 和一段 JSON 参数字符串，Codex 给命令行。这里统一成
 * 「动词 + 关键参数」的形态，原始参数一律留在展开卡片里，不在折叠态重复。
 */

export type ToolCategory =
  | "search"
  | "list"
  | "read"
  | "write"
  | "edit"
  | "command"
  | "web"
  | "browser"
  | "ask"
  | "other";

export interface ToolSummaryInput {
  /** 执行器给的原始工具名，例如 `Grep`、`search_text`、`shell`。 */
  name?: string | undefined;
  /** 原始参数：JSON 字符串（DSH）或 JSON.stringify 后的对象（native）。 */
  args?: string | undefined;
  /** 旧字段：命令或路径，作为参数缺失时的兜底。 */
  command?: string | undefined;
  /** 写入类工具的目标文件。 */
  file?: string | undefined;
  /** Codex 风格的多路径结果。 */
  paths?: readonly string[] | undefined;
}

export interface ToolSummary {
  category: ToolCategory;
  /** 折叠行的动词，例如「已查找文件内容」。 */
  verb: string;
  /** 跟在动词后的关键参数：检索词、命令、路径或网址。 */
  target?: string;
  /** target 的渲染方式：query 加引号，其余原样。 */
  targetKind?: "query" | "command" | "path" | "url";
  /** 工具作用的路径，折叠行以「in …」追加。 */
  path?: string;
}

const CATEGORY_RULES: ReadonlyArray<readonly [ToolCategory, RegExp]> = [
  ["search", /grep|search|find|match|lookup/],
  ["list", /list|glob|\bls\b|dir|tree/],
  ["edit", /patch|edit|replace|rewrite/],
  ["write", /write|create|save|generate|upload/],
  ["read", /read|view|\bcat\b|open|document|notebook/],
  ["command", /bash|shell|exec|command|terminal|powershell|\bcmd\b|run/],
  ["browser", /browser|screenshot|capture|playwright|click|scroll|navigate/],
  ["web", /fetch|web|url|http|curl/],
  ["ask", /ask|question|clarify/]
];

const VERBS: Record<ToolCategory, string> = {
  search: "已查找文件内容",
  list: "已列出文件",
  read: "已读取文件",
  write: "已写入文件",
  edit: "已修改文件",
  command: "已执行命令",
  web: "已读取网页",
  browser: "已操作浏览器",
  ask: "需要你补充信息",
  other: "已执行一步"
};

const QUERY_KEYS = ["pattern", "query", "search", "q", "regex", "term", "needle"];
const PATH_KEYS = ["path", "file_path", "filePath", "file", "filename", "dir", "directory", "cwd", "target"];
const COMMAND_KEYS = ["command", "cmd", "script", "shell"];
const URL_KEYS = ["url", "href", "link", "uri"];

export function categorizeTool(name: string | undefined): ToolCategory {
  const id = name?.trim().toLowerCase();
  if (!id) return "other";
  // MCP 工具是「服务器/方法」形态，名字本身就是要展示的信息，不做语义归类。
  if (id.startsWith("mcp") || id.includes("/")) return "other";
  for (const [category, rule] of CATEGORY_RULES) {
    if (rule.test(id)) return category;
  }
  return "other";
}

export function summarizeTool(input: ToolSummaryInput): ToolSummary {
  const name = input.name?.trim();
  const category = categorizeTool(name);
  const verb = category === "other" && name ? `已调用 ${prettyToolName(name)}` : VERBS[category];
  const record = parseArgs(input.args);
  const query = pickString(record, QUERY_KEYS);
  const path = pickString(record, PATH_KEYS) ?? trimmed(input.file) ?? trimmed(input.paths?.[0]);
  const command = commandText(input, record);
  const url = pickString(record, URL_KEYS);

  if (query && path) return { category, verb, target: query, targetKind: "query", path };
  if (query) return { category, verb, target: query, targetKind: "query" };
  if (command) return { category, verb, target: command, targetKind: "command" };
  if (url) return { category, verb, target: url, targetKind: "url" };
  if (path) return { category, verb, target: path, targetKind: "path" };
  return { category, verb };
}

/** 展开卡片的第一行：工具名 + 原始参数，保持单行等宽。 */
export function toolArgsLine(input: ToolSummaryInput): string | null {
  const name = input.name?.trim();
  const raw = trimmed(input.args) ?? trimmed(input.command);
  if (!name && !raw) return null;
  const head = name ?? "tool";
  return raw ? `${head} ${clipOneLine(raw, 600)}` : head;
}

export function clipOneLine(text: string, max: number): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, max)}…` : single;
}

function parseArgs(args: string | undefined): Record<string, unknown> | null {
  const text = trimmed(args);
  if (!text || !text.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    // 参数被截断或不是合法 JSON 时退化成「只有动词」的一行，绝不抛错。
    return null;
  }
}

function commandText(input: ToolSummaryInput, record: Record<string, unknown> | null): string | undefined {
  const fromArgs = pickString(record, COMMAND_KEYS);
  if (fromArgs) return fromArgs;
  const rawArgs = trimmed(input.args);
  if (rawArgs && !rawArgs.startsWith("{")) return rawArgs;
  const legacy = trimmed(input.command);
  return legacy && !legacy.startsWith("{") ? legacy : undefined;
}

function pickString(record: Record<string, unknown> | null, keys: readonly string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function trimmed(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

function prettyToolName(name: string): string {
  return name.replace(/^mcp__/, "").replaceAll("__", "/");
}
