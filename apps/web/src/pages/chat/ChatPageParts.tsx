import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { GoalBar } from "../../components/GoalBar.tsx";
import { GoalDialog } from "../../components/GoalDialog.tsx";
import { GoalManageDialog, type GoalManageMode } from "../../components/GoalManageDialog.tsx";
import { PlanBar } from "../../components/PlanBar.tsx";
import { PlanDialog } from "../../components/PlanDialog.tsx";
import {
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock,
  Copy,
  Crosshair,
  FileText,
  Folder,
  Gauge,
  GitBranch,
  Loader2,
  PanelRightOpen,
  Paperclip,
  Pause,
  Play,
  Plug,
  Power,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Users,
  X
} from "lucide-react";
import { ApiError, api, chatStream, type GoalSettingsInput } from "../../lib/api.ts";
import { attachmentPreviewTarget, artifactPreviewTarget, type PreviewTarget } from "../../lib/workspace-preview.ts";
import type { RunInfo } from "../../components/InlineRun.tsx";
const InlineRun = lazy(() => import("../../components/InlineRun.tsx").then((module) => ({ default: module.InlineRun })));
const ChatWorkspacePanel = lazy(() => import("../../components/ChatWorkspacePanel.tsx").then((module) => ({ default: module.ChatWorkspacePanel })));
const Markdown = lazy(() => import("../../components/Markdown.tsx").then((module) => ({ default: module.Markdown })));
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from "@hearth/core/constants";
import type {
  ContextUsageSnapshot,
  GoalAction,
  GoalContractPatch,
  GoalExecutionProfile,
  McpRegistryCandidate,
  McpServerView
} from "@hearth/core";
import { formatBytes, formatDuration, formatTime } from "../../lib/format.ts";
import { getChatSelection, requestChat, setChatBusy, syncChatSelection, useChatSelection } from "../../lib/chat-selection.ts";
import { copyToClipboard } from "../../lib/clipboard.ts";
import { executorLabel } from "../../lib/labels.ts";
import type {
  ChatAttachment,
  ChatMessageRecord,
  ConversationDetail,
  ConversationListItem,
  ConversationSettings,
  ConversationSettingsPatch,
  ExecutorId,
  PlanActionName,
  ReasoningCapabilityView,
  ReasoningEffort,
  TaskFollowUpMode,
  TaskResumeReference
} from "../../lib/types.ts";

export const PENDING_SETTINGS: ConversationSettings = {
  executorEnabled: { native: true, codex: false, "deepseek-harness": false },
  approvalMode: "workspace",
  permissionProfile: "workspace",
  preferredExecutorId: "native",
  agentMode: "single",
  capabilityMode: "standard"
};

const WORKSPACE_WIDTH_KEY = "hearth.workspace-width";
const DEFAULT_WORKSPACE_WIDTH = 460;
const MIN_WORKSPACE_WIDTH = 320;
const MAX_WORKSPACE_WIDTH = 760;
const MIN_CHAT_WIDTH = 420;

function clampWorkspaceWidth(width: number): number {
  const maxByWindow = Math.max(MIN_WORKSPACE_WIDTH, window.innerWidth - MIN_CHAT_WIDTH - 24);
  return Math.round(Math.min(Math.max(width, MIN_WORKSPACE_WIDTH), Math.min(MAX_WORKSPACE_WIDTH, maxByWindow)));
}

function initialWorkspaceWidth(): number {
  try {
    const stored = Number(localStorage.getItem(WORKSPACE_WIDTH_KEY));
    if (Number.isFinite(stored) && stored > 0) return clampWorkspaceWidth(stored);
  } catch {
    // Storage can be unavailable; the default width still works.
  }
  return clampWorkspaceWidth(DEFAULT_WORKSPACE_WIDTH);
}

function compactMcpValues(values: Record<string, string>): Record<string, string> | undefined {
  const entries = Object.entries(values).filter(([, value]) => value.trim().length > 0);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const EXECUTOR_ORDER: ExecutorId[] = ["deepseek-harness", "codex", "native"];
const TERMINAL_GOAL_STATES = new Set(["done", "cancelled", "failed"]);

type ComposerModeId = "full" | "plan" | "goal";
type ComposerCommandId = "plan" | "goal" | "skill" | "mcp";
interface ComposerCommand {
  id: ComposerCommandId;
  command: string;
  description: string;
}
const COMPOSER_COMMANDS: ComposerCommand[] = [
  { id: "plan", command: "/plan", description: "先只读调查，给出计划，然后开始执行" },
  { id: "goal", command: "/goal", description: "多轮推进一个目标，直到验收完成" },
  { id: "skill", command: "/skill", description: "搜索、安装并选择本次任务使用的技能" },
  { id: "mcp", command: "/mcp", description: "搜索、安装并选择本次任务使用的 MCP 工具" }
];
const MAX_SELECTED_MCP_SERVERS = 8;

interface ComposerModeOption {
  id: ComposerModeId;
  label: string;
}
const COMPOSER_MODES: ComposerModeOption[] = [
  { id: "full", label: "普通对话" },
  { id: "plan", label: "计划" },
  { id: "goal", label: "目标" }
];

interface TimelineMessage {
  kind: "message";
  key: string;
  at: string;
  message: ChatMessageRecord;
}

interface TimelineRun {
  kind: "run";
  key: string;
  at: string;
  task: RunInfo;
}

interface OutgoingMessage {
  text: string;
  attachments: ChatAttachment[];
  skillId: string | null;
  mcpServerIds: string[];
  goalMode?: boolean;
  goalSettings?: GoalSettingsInput;
  planMode?: boolean;
}

interface ChatExecution {
  reasoning: string;
  durationMs: number;
}

/** 每个会话独立的草稿：切换会话时输入框、附件和本轮选择都跟着会话走。 */
interface ConversationDraft {
  input: string;
  attachments: ChatAttachment[];
  skillId: string | null;
  mcpServerIds: string[];
}

function previewKeyOf(preview: PreviewTarget): string {
  return `${preview.name}::${preview.url}`;
}

interface ContextBreakdown {
  system?: number;
  conversation?: number;
  conversation_tasks?: number;
  history?: number;
  personal?: number;
  memory?: number;
  library?: number;
  skill?: number;
  attachments?: number;
  user?: number;
  task?: number;
  executor?: number;
  tools?: number;
  tool_results?: number;
  other?: number;
  [key: string]: number | undefined;
}

interface ContextUsage extends Omit<ContextUsageSnapshot, "reasoningEffort" | "breakdown" | "contextWindowTokens" | "model" | "measuredAt"> {
  contextWindowTokens?: number;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  breakdown?: ContextBreakdown;
  measuredAt: string;
}

function asContextUsage(snapshot: ContextUsageSnapshot | null | undefined): ContextUsage | null {
  if (!snapshot) return null;
  const { reasoningEffort, ...rest } = snapshot;
  return {
    ...rest,
    ...(reasoningEffort ? { reasoningEffort: reasoningEffort as ReasoningEffort } : {})
  };
}

/**
 * Provider measurements beat estimates; a task hand-off beats a pre-dispatch
 * estimate; and a timestamp breaks ties between two measurements.
 */
function preferContextUsage(previous: ContextUsage | null, next: ContextUsage | null): ContextUsage | null {
  if (!next) return previous;
  if (!previous) return next;
  if (next.source === "pending") {
    // A new task hand-off replaces a chat measurement (its window may differ),
    // but never replaces a measured snapshot from another task.
    return previous.source === "measured" && previous.scope === "task" ? previous : next;
  }
  if (previous.source === "pending" && next.source === "estimated") return previous;
  const previousRank = previous.source === "measured" ? 2 : previous.source === "estimated" ? 1 : 0;
  const nextRank = next.source === "measured" ? 2 : next.source === "estimated" ? 1 : 0;
  if (previousRank !== nextRank) return nextRank > previousRank ? next : previous;
  const previousAt = Date.parse(previous.measuredAt ?? "") || 0;
  const nextAt = Date.parse(next.measuredAt ?? "") || 0;
  return nextAt >= previousAt ? next : previous;
}



export const EFFORT_ORDER: ReasoningEffort[] = ["off", "minimal", "low", "medium", "high", "max"];

export function mcpServerDescription(server: McpServerView): string {
  const recorded = typeof server.manifest.description === "string" ? server.manifest.description.trim() : "";
  if (recorded) return recorded;
  const names = server.tools.slice(0, 3).map((tool) => tool.name).join("、");
  const suffix = server.tools.length > 3 ? " 等" : "";
  if (names) return `本轮可调用 ${server.tools.length} 个工具：${names}${suffix}`;
  if (server.error) return `MCP 连接异常：${server.error}`;
  return server.enabled ? "已启用的 MCP 服务器，为本轮任务提供工具" : "已停用的 MCP 服务器";
}

export const EFFORT_META: Record<ReasoningEffort, { label: string; description: string }> = {
  off: { label: "关闭", description: "关闭模型思考，速度最快；目前仅 DeepSeek 等支持思考开关的模型生效。" },
  minimal: { label: "极简", description: "低强度思考（DeepSeek 上与“低”相同），适合简单任务。" },
  low: { label: "低", description: "轻量思考，速度优先。" },
  medium: { label: "中", description: "速度与质量平衡，适合大多数对话。" },
  high: { label: "高", description: "更深推理，适合代码、分析与长任务。" },
  max: { label: "极高", description: "最深推理，最慢但复杂任务最稳。" }
};

export function reasoningEffortLabel(effort: ReasoningEffort): string {
  return EFFORT_META[effort].label;
}

/** Human-readable tooltip: what this UI level actually sends for the current model. */
export function effortNativeLabel(capability: ReasoningCapabilityView | null, effort: ReasoningEffort): string {
  const base = EFFORT_META[effort].description;
  if (!capability) return base;
  const native = capability.nativeValues?.[effort] ?? effort;
  const mapped = native !== effort ? ` → ${native}` : "";
  return `${base}${mapped ? `（实际发送 ${mapped.replace(" → ", "")}）` : ""}`;
}

export function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(Math.max(0, Math.round(value)));
}

export function estimateTokensFast(text: string): number {
  return text ? Math.max(1, Math.ceil(text.length / 4)) : 0;
}

export function estimateAttachmentTokens(attachments: Array<Pick<ChatAttachment, "bytes" | "mimeType">>): number {
  return attachments.reduce((total, attachment) => {
    if (attachment.mimeType.startsWith("image/")) return total + 1_000;
    return total + Math.min(32_000, Math.max(1, Math.ceil(attachment.bytes / 4)));
  }, 0);
}

export function clipboardFile(file: File, index: number): File {
  if (file.name && file.name !== "image.png") return file;
  const extension = file.type.startsWith("image/") ? file.type.slice("image/".length).replace("jpeg", "jpg") : "bin";
  return new File([file], `pasted-${Date.now()}-${index + 1}.${extension}`, {
    type: file.type || "application/octet-stream",
    lastModified: file.lastModified
  });
}

export function isTaskNoise(message: ChatMessageRecord): boolean {
  if (message.kind === "task_status") return true;
  if (message.role !== "assistant") return false;
  return message.content.startsWith("已派出任务：");
}

export function isImageAttachment(attachment: Pick<ChatAttachment, "name" | "mimeType">): boolean {
  if (attachment.mimeType.toLowerCase().startsWith("image/")) return true;
  return /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i.test(attachment.name);
}

/** 图片附件直接给出缩略图，不再只显示文件名。 */
export function MessageAttachmentChip({
  attachment,
  onPreview
}: {
  attachment: ChatAttachment;
  onPreview: (preview: PreviewTarget) => void;
}) {
  const image = isImageAttachment(attachment);
  return (
    <button
      type="button"
      className={`message-attachment${image ? " with-thumb" : ""}`}
      onClick={() => onPreview(attachmentPreviewTarget(attachment))}
      title={`${attachment.name} · ${formatBytes(attachment.bytes)} · 在侧边栏预览`}
    >
      {image
        ? <img className="message-attachment-thumb" src={api.attachmentUrl(attachment.id)} alt={attachment.name} loading="lazy" />
        : <FileText size={12} />}
      <span>{attachment.name}</span>
    </button>
  );
}

export const ChatBubble = memo(function ChatBubble({
  message,
  execution,
  onPreview
}: {
  message: ChatMessageRecord;
  execution?: ChatExecution | undefined;
  onPreview: (preview: PreviewTarget) => void;
}) {
  if (message.role === "user") {
    return (
      <div className="message-row user">
        <div className="message-bubble user-bubble">
          {message.content && <CopyButton text={message.content} className="message-copy" />}
          {message.content && <p className="plain-message">{message.content}</p>}
          {message.content && <RememberThisButton content={message.content} />}
          {message.attachments.length > 0 && (
            <div className="message-attachments">
              {message.attachments.map((attachment) => (
                <MessageAttachmentChip key={attachment.id} attachment={attachment} onPreview={onPreview} />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="message-row assistant">
      {execution && <ChatExecutionSummary execution={execution} />}
      <AssistantBubble
        content={message.taskId ? stripDeliverySection(message.content) : message.content}
        copyText={message.content}
        createdAt={message.createdAt}
      />
      {message.attachments.length > 0 && (
        <div className="message-attachments assistant-attachments">
          {message.attachments.map((attachment) => (
            <MessageAttachmentChip key={attachment.id} attachment={attachment} onPreview={onPreview} />
          ))}
        </div>
      )}
      {message.taskId && message.kind !== "task_status" && <TaskAnswerFiles taskId={message.taskId} onPreview={onPreview} />}
    </div>
  );
});

function RememberThisButton({ content }: { content: string }) {
  const client = useQueryClient();
  const [saved, setSaved] = useState(false);
  const remember = useMutation({
    mutationFn: async (text: string) => {
      const created = await api.memoryCreate({
        kind: "preference",
        content: text,
        subjectKey: "preference.user." + Date.now().toString(36),
        scope: "global",
        tier: "curated",
        confidence: "high",
        source: { type: "user", id: null, label: "聊天里记住", excerpt: content.slice(0, 300) }
      });
      return api.memoryConfirm(created.id);
    },
    onSuccess: async () => {
      setSaved(true);
      await client.invalidateQueries({ queryKey: ["memory"] });
    }
  });
  if (saved) return <span className="message-remembered"><Check size={11} /> 已记住</span>;
  return (
    <button
      type="button"
      className="message-remember"
      title="把这条消息提炼成一条常驻记忆"
      onClick={() => {
        const text = window.prompt("要记住什么？（建议改成一句稳定、可复用的话）", content.slice(0, 600));
        if (text?.trim()) remember.mutate(text.trim());
      }}
    >
      <Brain size={11} /> 记住这条
    </button>
  );
}

export function ChatExecutionSummary({ execution }: { execution: ChatExecution }) {  const [open, setOpen] = useState(false);
  return (
    <div className="chat-execution">
      <button type="button" className="chat-execution-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>共用时 {formatDuration(execution.durationMs)}</span>
      </button>
      {open && <p className="chat-execution-reasoning">{execution.reasoning}</p>}
    </div>
  );
}

export const TaskAnswerFiles = memo(function TaskAnswerFiles({ taskId, onPreview }: { taskId: string; onPreview: (preview: PreviewTarget) => void }) {
  const taskQuery = useQuery({
    queryKey: ["task", taskId],
    queryFn: () => api.task(taskId),
    staleTime: 30_000
  });
  const task = taskQuery.data?.task;
  const files = deliverableFiles(task, taskQuery.data?.artifacts ?? []);
  if (files.length === 0) return null;
  return (
    <div className="answer-files">
      {files.map((file) => (
        <button key={file.id} type="button" onClick={() => onPreview(artifactPreviewTarget(file))} title={`${file.relativePath}\n点击在侧边栏预览`}>
          <FileText size={12} />
          {fileName(file.relativePath)}
          <small>{formatBytes(file.bytes)}</small>
        </button>
      ))}
    </div>
  );
});

export const AssistantBubble = memo(function AssistantBubble({
  content,
  copyText,
  reasoning = "",
  createdAt,
  streaming = false
}: {
  content: string;
  copyText?: string;
  reasoning?: string;
  createdAt?: string;
  streaming?: boolean;
}) {
  const reasoningRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const element = reasoningRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [reasoning]);

  return (
    <div className={`message-bubble assistant-bubble ${streaming ? "streaming" : ""}`}>
      {copyText && !streaming && <CopyButton text={copyText} className="message-copy" />}
      {reasoning && (
        <div className="reasoning-block">
          <div className="reasoning-label"><Loader2 size={12} className="spin" /> 思考过程</div>
          <div className="reasoning-text" ref={reasoningRef}>{reasoning}</div>
        </div>
      )}
      {content && (streaming ? (
        <div className="chat-markdown chat-streaming-text">{content}</div>
      ) : (
        <Suspense fallback={<div className="chat-markdown chat-streaming-text">{content}</div>}>
          <Markdown className="chat-markdown">{content}</Markdown>
        </Suspense>
      ))}
      {createdAt && <time>{formatTime(createdAt)}</time>}
    </div>
  );
});

export function CopyButton({ text, className = "" }: { text: string; className?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>();

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    window.clearTimeout(timer.current);
    try {
      await copyToClipboard(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    timer.current = window.setTimeout(() => setState("idle"), 1_600);
  }

  const title = state === "copied" ? "已复制" : state === "failed" ? "复制失败" : "复制";
  return (
    <button
      type="button"
      className={`copy-button ${state} ${className}`.trim()}
      onClick={(event) => {
        event.stopPropagation();
        void copy();
      }}
      title={title}
      aria-label={title}
    >
      {state === "copied" ? <Check size={13} /> : state === "failed" ? <X size={13} /> : <Copy size={13} />}
    </button>
  );
}

export const INTERNAL_ARTIFACT_NAMES = new Set(["run-manifest.json", "pr-preview.json"]);

export function deliverableFiles(
  task: { expectedOutputs?: string[] } | undefined,
  artifacts: Array<{ id: string; taskId: string; relativePath: string; mimeType: string; bytes: number }>
): Array<{ id: string; taskId: string; relativePath: string; mimeType: string; bytes: number }> {
  return artifacts.filter((artifact) => {
    const path = artifact.relativePath.replace(/\\/g, "/");
    const name = path.split("/").pop() ?? path;
    if (INTERNAL_ARTIFACT_NAMES.has(name)) return false;
    if (path.startsWith("inputs/") || path.startsWith("runtime/") || path.startsWith(".hearth/")) return false;
    if (path.toLowerCase().endsWith(".json") && !isExpectedPath(path, task?.expectedOutputs)) return false;
    return true;
  }).slice(0, 6);
}

export function isExpectedPath(path: string, expectedOutputs: string[] | undefined): boolean {
  if (!expectedOutputs) return true;
  return expectedOutputs.some((expected) => {
    const normalized = expected.replace(/\\/g, "/").replace(/\/+$/, "");
    return path === normalized || path.startsWith(`${normalized}/`);
  });
}

export function fileName(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || path;
}

export function stripDeliverySection(content: string): string {
  // Older answers embedded the file list in markdown; files are chips now.
  const marker = "\n\n**交付文件**";
  const index = content.indexOf(marker);
  return index === -1 ? content : content.slice(0, index);
}

export function ChatNotice({ icon, tone, children }: { icon: React.ReactNode; tone: "warn" | "info"; children: React.ReactNode }) {
  return <div className={`chat-notice ${tone}`}>{icon}<span>{children}</span></div>;
}
