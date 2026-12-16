import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Copy,
  FilePlus,
  FileText,
  Globe,
  ListTree,
  Loader2,
  MousePointerClick,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Terminal,
  TriangleAlert,
  Wrench
} from "lucide-react";
import { api } from "../lib/api.ts";
import { formatDuration } from "../lib/format.ts";
import { clipOneLine, summarizeTool, toolArgsLine, type ToolSummary, type ToolSummaryInput } from "../lib/toolRow.ts";
import type { TaskProgressDetail, TaskStatus, TaskView } from "../lib/types.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { AgentRoster } from "./AgentRoster.tsx";
import { MergePanel } from "./MergePanel.tsx";
import { BrowserTaskPanel } from "./BrowserTaskPanel.tsx";
import { Markdown } from "./Markdown.tsx";
import { TaskStatusIcon } from "./TaskStatusIcon.tsx";
import { TodoChecklist, type TodoChecklistItem } from "./TodoChecklist.tsx";

export interface RunInfo {
  id: string;
  title: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  executorId?: string | null;
}

const RUN_LABELS: Record<TaskStatus, string> = {
  queued: "等待执行",
  running: "执行中",
  waiting_input: "需要补充信息",
  waiting_approval: "等待你确认",
  waiting_budget: "已暂停",
  paused: "已暂停",
  completed: "已完成",
  failed: "执行失败",
  recoverable: "执行中断",
  cancelled: "已取消"
};

const ACTIVE_STATUSES: TaskStatus[] = ["queued", "running", "waiting_input", "waiting_approval"];
const ATTENTION_STATUSES: TaskStatus[] = ["failed", "recoverable", "waiting_input", "waiting_approval", "paused"];
const FINISHED_STATUSES: TaskStatus[] = ["completed", "cancelled"];

interface ToolDetail {
  key: string;
  title: string;
  /** 执行器给的原始工具名，折叠行按它选动词，展开行按它做标题。 */
  name?: string;
  /** 原始参数（JSON 字符串），展开卡片第一行原样展示。 */
  args?: string;
  command?: string;
  output?: string;
  status?: string;
  durationMs?: number;
  exitCode?: number;
  paths?: string[];
  /** 失败原因摘要，折叠时也透出。 */
  reason?: string;
  /** 失败的错误码，例如 TOOL_EXEC_FAILED。 */
  errorCode?: string;
  /** 写入的文件路径（write_file / apply_patch） */
  file?: string;
  /** write_file 的完整正文 / apply_patch 的补丁正文 */
  content?: string;
  /** 完整正文是 Markdown 文件时按渲染结果展示，而不是 raw text。 */
  markdown?: boolean;
  /** 工具返回的图片（截图、PDF 页面），在详情里直接预览。 */
  images?: Array<{ path: string; alt?: string }>;
  /** 本任务里第一次写这个交付物：默认展开完整内容 */
  autoExpand?: boolean;
  /** 参数还在生成中的占位行；真正的 tool.started 到达后整行消失。 */
  preview?: boolean;
  /** 被真正开始的调用取代，渲染前过滤掉。 */
  superseded?: boolean;
}

export type Entry =
  | { type: "narration"; key: string; text: string }
  | { type: "reasoning"; key: string; text: string }
  | { type: "label"; key: string; text: string; tools: ToolDetail[] }
  | { type: "system"; key: string; text: string }
  | { type: "error"; key: string; text: string };

const DETAIL_OUTPUT_LIMIT = 4_000;
const LABEL_LIMIT = 28;
// Runtime control tools only mutate the plan/todo state. The plan and its
// progress are rendered by TodoChecklist; showing the raw tool result here
// duplicates that UI and leaks internal <active_plan> context.
const PLAN_CONTROL_TOOLS = new Set(["submit_plan", "todo_write", "todo_read"]);

export const InlineRun = memo(function InlineRun({ task, defaultOpen }: { task: RunInfo; defaultOpen?: boolean }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(() => defaultOpen ?? !FINISHED_STATUSES.includes(task.status));
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [copiedTool, setCopiedTool] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [clock, setClock] = useState(() => Date.now());
  const statusRef = useRef(task.status);

  const copyTool = (tool: ToolDetail) => {
    const line = toolArgsLine(tool) ?? tool.title;
    const text = tool.output ? `${line}\n\n${tool.output}` : line;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedTool(tool.key);
        window.setTimeout(() => {
          setCopiedTool((current) => (current === tool.key ? null : current));
        }, 1_600);
      })
      .catch(() => undefined);
  };

  const taskQuery = useQuery({
    queryKey: ["task", task.id],
    queryFn: () => api.task(task.id),
    enabled: Boolean(task.id),
    refetchInterval: (query) => {
      const current = query.state.data?.task.status ?? task.status;
      // SSE appends progress immediately. Poll less often as a recovery path
      // for a missed event or a reconnecting EventSource.
      return ACTIVE_STATUSES.includes(current) ? 5_000 : false;
    },
    staleTime: 1_000
  });
  const view = taskQuery.data;
  const status = view?.task.status ?? task.status;
  const active = ACTIVE_STATUSES.includes(status);
  // The persisted task error is the source of truth, but older interrupted
  // runs may only carry the failure on the run record. Never show a stop with
  // no explanation.
  const error = view?.task.error ?? lastRunFailure(view);
  const visibleError = error && !isRetiredTaskNotice(error.message) ? error : null;
  const recovery = view?.recovery ?? null;
  const blockingReasons = (recovery?.reasons ?? []).filter((reason) => reason.severity === "blocking");
  const manualRecovery = recovery?.kind === "manual";
  const resumable = Boolean(view?.resume) && !manualRecovery && (status === "recoverable" || status === "failed" || status === "paused");
  const needsAcknowledgement = recovery?.kind === "reconcile" && blockingReasons.length > 0;
  const expectedOutputs = view?.task.expectedOutputs;
  const entries = useMemo(
    () => collectEntries(view?.events ?? [], expectedOutputs),
    [view?.events, expectedOutputs]
  );
  const todos = useMemo(() => latestTodos(view?.events ?? []), [view?.events]);
  const pendingApprovals = (view?.approvals ?? []).filter((approval) => approval.status === "pending");
  const duration = useMemo(
    () => runDuration(view?.runs ?? [], clock) ?? (active ? elapsedSince(task.createdAt, clock) : null),
    [view?.runs, clock, active, task.createdAt]
  );

  useEffect(() => {
    if (!active) {
      setClock(Date.now());
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setClock(Date.now());
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [active]);

  useEffect(() => {
    const previous = statusRef.current;
    statusRef.current = status;
    if (previous === status) return;
    if (FINISHED_STATUSES.includes(status)) {
      // Keep a tracked checklist visible after completion; collapse runs that never had one.
      if (todos.length === 0) setOpen(false);
      return;
    }
    if (ACTIVE_STATUSES.includes(status) || ATTENTION_STATUSES.includes(status)) setOpen(true);
  }, [status, todos.length]);

  const retryMutation = useMutation({
    mutationFn: () => api.retry(task.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["task", task.id] });
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
    }
  });

  const resumeMutation = useMutation({
    mutationFn: (options: { acknowledge?: boolean; note?: string } = {}) => {
      if (!view?.resume) throw new Error("没有可用的检查点，无法继续");
      return api.resume(task.id, view.resume, options);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["task", task.id] });
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
    }
  });

  const replyMutation = useMutation({
    mutationFn: (content: string) => api.addFollowUp(task.id, content, "queue"),
    onSuccess: async () => {
      setReply("");
      await queryClient.invalidateQueries({ queryKey: ["task", task.id] });
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
    }
  });

  const confirmMutation = useMutation({
    mutationFn: (note?: string) => api.confirmWaiting(task.id, note),
    onSuccess: async () => {
      setReply("");
      await queryClient.invalidateQueries({ queryKey: ["task", task.id] });
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
    }
  });

  const todosMutation = useMutation({
    mutationFn: (nextTodos: TodoChecklistItem[]) => api.setTodos(task.id, nextTodos),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["task", task.id] });
    }
  });

  const statusLabel = status === "waiting_input" && view?.task.waitingKind === "plan_approval"
    ? "等待确认计划"
    : RUN_LABELS[status];
  const headline = status === "completed"
    ? duration !== null ? `共用时 ${formatDuration(duration)}` : "已完成"
    : `${statusLabel}${status !== "paused" && resumable ? " · 可继续" : ""}${duration !== null ? ` · ${formatDuration(duration)}` : ""}`;
  // 折叠状态下也透出当前动作，接近 Codex 的“正在执行 …”一行摘要。
  const currentActivity = useMemo(() => {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (!entry) continue;
      if (entry.type === "narration" || entry.type === "system") {
        const text = entry.text.replace(/\s+/g, " ").trim();
        if (text) return text;
        continue;
      }
      if (entry.type === "error" || entry.type === "reasoning") continue;
      const tool = entry.tools[0];
      if (!tool) continue;
      const command = tool.command ? firstLine(tool.command) : tool.paths?.[0];
      return command ? `${entry.text} · ${command}` : entry.text;
    }
    return "";
  }, [entries]);

  return (
    <div className={`inline-run ${status}`}>
      <button
        type="button"
        className="inline-run-head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span className="inline-run-head-icon">
          {status === "running" || status === "queued"
            ? <Loader2 size={12} className="spin" />
            : FINISHED_STATUSES.includes(status)
              ? <span className="inline-run-check" aria-hidden="true" />
              : <TaskStatusIcon status={status} size={12} />}
        </span>
        <span className="inline-run-headline">{headline}</span>
        {active && currentActivity && (
          <span className="inline-run-activity" title={currentActivity}>{currentActivity}</span>
        )}
        {!open && todos.length > 0 && (
          <span className="inline-run-todos-badge">
            清单 {todos.filter((todo) => todo.status === "completed").length}/{todos.length}
          </span>
        )}
      </button>

      {open && (
        <div className="inline-run-body">
          {pendingApprovals.length > 0 && (
            <div className="inline-run-approvals">
              {pendingApprovals.map((approval) => (
                <ApprovalCard
                  key={approval.id}
                  approval={approval}
                  effect={view?.effects.find((effect) => effect.id === approval.effectId)}
                />
              ))}
            </div>
          )}

          <BrowserTaskPanel taskId={task.id} />
          <TodoChecklist
            todos={todos}
            editable={active || status === "paused"}
            saving={todosMutation.isPending}
            onEdit={(nextTodos) => todosMutation.mutate(nextTodos)}
          />
          {todosMutation.isError && (
            <p className="inline-run-error">清单保存失败：{(todosMutation.error as Error | null)?.message ?? "请重试"}</p>
          )}
          <AgentRoster events={view?.events ?? []} />
          <MergePanel taskId={task.id} active={active} />

          {entries.length === 0 && active && (
            <p className="inline-run-muted"><Loader2 size={12} className="spin" /> 正在准备执行…</p>
          )}

          {entries.length > 0 && (
            <div className="inline-run-trail">
              {entries.map((entry) => entry.type === "narration" ? (
                <p key={entry.key} className="inline-run-narration">{entry.text}</p>
              ) : entry.type === "system" ? (
                <p key={entry.key} className="inline-run-system">{entry.text}</p>
              ) : entry.type === "error" ? (
                <p key={entry.key} className="inline-run-trail-error"><TriangleAlert size={12} /> {entry.text}</p>
              ) : entry.type === "reasoning" ? (
                <div key={entry.key} className="inline-run-step">
                  <button
                    type="button"
                    className="inline-run-label expandable"
                    onClick={() => setExpandedTools((prev) => ({ ...prev, [entry.key]: !prev[entry.key] }))}
                    aria-expanded={Boolean(expandedTools[entry.key])}
                  >
                    <span className="inline-run-label-mark" aria-hidden="true"><Sparkles size={11} /></span>
                    <span className="inline-run-label-text">思考</span>
                    {!expandedTools[entry.key] && (
                      <code className="inline-run-label-target">{clipOneLine(entry.text, 64)}</code>
                    )}
                    {expandedTools[entry.key]
                      ? <ChevronDown size={11} className="inline-run-label-chevron" />
                      : <ChevronRight size={11} className="inline-run-label-chevron" />}
                  </button>
                  {expandedTools[entry.key] && (
                    <div className="inline-run-detail">
                      <p className="inline-run-reasoning">{entry.text}</p>
                    </div>
                  )}
                </div>
              ) : (
                <div key={entry.key} className="inline-run-step">
                  <ToolRow
                    entry={entry}
                    expanded={isEntryExpanded(entry, expandedTools)}
                    onToggle={() => setExpandedTools((prev) => ({ ...prev, [entry.key]: !isEntryExpanded(entry, expandedTools) }))}
                  />
                  {isEntryExpanded(entry, expandedTools) && entry.tools.length > 0 && (
                    <div className="inline-run-detail">
                      {entry.tools.map((tool) => (
                        <ToolCard
                          key={tool.key}
                          tool={tool}
                          taskId={task.id}
                          copied={copiedTool === tool.key}
                          onCopy={() => copyTool(tool)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {status === "waiting_input" && view?.task.waitingKind === "plan_approval" && (
            <div className="inline-run-question inline-run-plan-confirm">
              <p>{view.task.resultSummary || view.task.nextAction || "计划已生成，请确认后继续。"}</p>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  confirmMutation.mutate(reply);
                }}
              >
                <input
                  value={reply}
                  onChange={(event) => setReply(event.target.value)}
                  placeholder="需要调整的话写在这里（可不填）"
                  disabled={confirmMutation.isPending}
                />
                <button
                  type="submit"
                  className="ghost-button small primary"
                  disabled={confirmMutation.isPending}
                >
                  {confirmMutation.isPending
                    ? <Loader2 size={12} className="spin" />
                    : <Play size={12} />}
                  确认并继续
                </button>
              </form>
              {confirmMutation.isError && (
                <p className="inline-run-error">{confirmMutation.error instanceof Error ? confirmMutation.error.message : "确认失败"}</p>
              )}
            </div>
          )}

          {status === "waiting_input" && view?.task.waitingKind !== "plan_approval" && (
            <div className="inline-run-question">
              <p>{view?.task.resultSummary || view?.task.nextAction || "执行器需要你补充一些信息。"}</p>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const text = reply.trim();
                  if (text) replyMutation.mutate(text);
                }}
              >
                <input
                  value={reply}
                  onChange={(event) => setReply(event.target.value)}
                  placeholder="补充信息后继续"
                  disabled={replyMutation.isPending}
                />
                <button type="submit" className="ghost-button small" disabled={!reply.trim() || replyMutation.isPending}>
                  {replyMutation.isPending ? <Loader2 size={12} className="spin" /> : null}继续
                </button>
              </form>
              {replyMutation.isError && (
                <p className="inline-run-error">{replyMutation.error instanceof Error ? replyMutation.error.message : "提交失败"}</p>
              )}
            </div>
          )}

          {status === "paused" && (
            <div className="inline-run-question">
              <p>{view?.task.nextAction || "已保存最近检查点，可以继续执行。"}</p>
              {view?.resume ? (
                <button
                  className="ghost-button small"
                  onClick={() => resumeMutation.mutate({})}
                  disabled={resumeMutation.isPending}
                >
                  {resumeMutation.isPending ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
                  继续
                </button>
              ) : (
                <p className="inline-run-error">没有可用的检查点，不能从暂停位置继续。</p>
              )}
              {resumeMutation.isError && (
                <p className="inline-run-error">{resumeMutation.error instanceof Error ? resumeMutation.error.message : "继续失败"}</p>
              )}
            </div>
          )}

          {visibleError && (
            <div className="inline-run-error-block">
              <div className="inline-run-error-title">
                <TriangleAlert size={13} />
                <span className="inline-run-error-code">{visibleError.code ?? visibleError.kind}</span>
                <span>{visibleError.message}</span>
              </div>
              {visibleError.details && visibleError.details.length > 0 && (
                <ul className="inline-run-error-details">
                  {visibleError.details.map((detail, index) => (
                    <li key={`${detail.code}:${index}`}>
                      <code>{detail.code}</code>
                      <span>{detail.message}</span>
                    </li>
                  ))}
                </ul>
              )}
              {visibleError.guidance && (
                <p className="inline-run-error-guidance">{visibleError.guidance}</p>
              )}
              <div className="inline-run-error-actions">
                {resumable && (
                  needsAcknowledgement ? (
                    <button
                      className="ghost-button small"
                      onClick={() => resumeMutation.mutate({
                        acknowledge: true,
                        note: "用户在客户端核对中断的工作区/外部状态后继续"
                      })}
                      disabled={resumeMutation.isPending}
                    >
                      {resumeMutation.isPending ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
                      我已核对，继续执行
                    </button>
                  ) : (
                    <button
                      className="ghost-button small"
                      onClick={() => resumeMutation.mutate({})}
                      disabled={resumeMutation.isPending}
                    >
                      {resumeMutation.isPending ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
                      继续执行
                    </button>
                  )
                )}
                {visibleError.recoverable && (!resumable || !needsAcknowledgement) && (
                  <button
                    className="ghost-button small"
                    onClick={() => retryMutation.mutate()}
                    disabled={retryMutation.isPending}
                  >
                    {retryMutation.isPending ? <Loader2 size={12} className="spin" /> : <RotateCcw size={12} />}
                    {view?.resume ? "重新开始" : "重试"}
                  </button>
                )}
              </div>
            </div>
          )}

          {resumeMutation.isError && (
            <p className="inline-run-error">{resumeMutation.error instanceof Error ? `继续失败：${resumeMutation.error.message}` : "继续失败，请重试"}</p>
          )}
          {retryMutation.isError && (
            <p className="inline-run-error">{retryMutation.error instanceof Error ? `重试失败：${retryMutation.error.message}` : "重试失败，请重试"}</p>
          )}
        </div>
      )}
    </div>
  );
});

export function isEntryExpanded(entry: Extract<Entry, { type: "label" }>, expandedTools: Record<string, boolean>): boolean {
  // 用户手动展开/折叠优先；否则交付物第一次写入时自动展开完整正文。
  return expandedTools[entry.key] ?? entry.tools.some((tool) => tool.autoExpand);
}

const TOOL_STATUS_LABELS: Record<string, string> = {
  completed: "已完成",
  ok: "已完成",
  success: "已完成",
  failed: "失败",
  error: "失败",
  running: "执行中",
  started: "执行中",
  pending: "等待中"
};

function toolStatusLabel(status: string): string {
  return TOOL_STATUS_LABELS[status] ?? status;
}

function toolInput(tool: ToolDetail): ToolSummaryInput {
  return {
    name: tool.name,
    args: tool.args,
    command: tool.command,
    file: tool.file,
    paths: tool.paths
  };
}

function toolIcon(summary: ToolSummary) {
  switch (summary.category) {
    case "search":
      return <Search size={11} />;
    case "list":
      return <ListTree size={11} />;
    case "read":
      return <FileText size={11} />;
    case "write":
      return <FilePlus size={11} />;
    case "edit":
      return <Pencil size={11} />;
    case "command":
      return <Terminal size={11} />;
    case "web":
      return <Globe size={11} />;
    case "browser":
      return <MousePointerClick size={11} />;
    case "ask":
      return <CircleHelp size={11} />;
    default:
      return <Wrench size={11} />;
  }
}

/** 折叠态一行：图标 + 动词 + 关键参数 +「in 路径」+ 展开箭头。 */
function ToolRow({ entry, expanded, onToggle }: {
  entry: Extract<Entry, { type: "label" }>;
  expanded: boolean;
  onToggle: () => void;
}) {
  const tool = entry.tools[0];
  const summary = tool ? summarizeTool(toolInput(tool)) : null;
  const expandable = entry.tools.length > 0;
  const failed = tool?.status === "failed";
  return (
    <button
      type="button"
      className={`inline-run-label${expandable ? " expandable" : ""}${failed ? " failed" : ""}`}
      onClick={() => {
        if (expandable) onToggle();
      }}
      aria-expanded={expandable ? expanded : undefined}
    >
      <span className="inline-run-label-mark" aria-hidden="true">
        {summary ? toolIcon(summary) : "▸"}
      </span>
      <span className="inline-run-label-text">{summary?.verb ?? entry.text}</span>
      {summary?.target && (
        <code className="inline-run-label-target" title={summary.target}>
          {summary.targetKind === "query" ? `"${clipOneLine(summary.target, 42)}"` : clipOneLine(summary.target, 56)}
        </code>
      )}
      {summary?.path && (
        <span className="inline-run-label-path" title={summary.path}>
          in <code>{clipOneLine(summary.path, 46)}</code>
        </span>
      )}
      {failed && tool?.reason && !expanded && (
        <span className="inline-run-inline-failure" title={tool.reason}>
          失败：{clipPreview(tool.reason)}
        </span>
      )}
      {expandable && (expanded
        ? <ChevronDown size={11} className="inline-run-label-chevron" />
        : <ChevronRight size={11} className="inline-run-label-chevron" />)}
    </button>
  );
}

/** 展开态：调用行（工具名 + 原始参数）+ 输出，样式接近图 2 的终端卡片。 */
function ToolCard({ tool, taskId, copied, onCopy }: {
  tool: ToolDetail;
  taskId: string;
  copied: boolean;
  onCopy: () => void;
}) {
  const call = toolArgsLine(tool);
  return (
    <div className={`inline-run-card${tool.status === "failed" ? " failed" : ""}`}>
      <div className="inline-run-card-head">
        <span className="inline-run-card-name">{tool.name ?? tool.title}</span>
        {tool.status && <span className={tool.status === "failed" ? "failed" : ""}>{toolStatusLabel(tool.status)}</span>}
        {tool.durationMs !== undefined && <span>{formatDuration(tool.durationMs)}</span>}
        {tool.exitCode !== undefined && <span>exit {tool.exitCode}</span>}
        {tool.errorCode && <span className="failed">{tool.errorCode}</span>}
        {call && (
          <button type="button" className="inline-run-card-copy" onClick={onCopy}>
            {copied ? <Check size={11} /> : <Copy size={11} />}
            {copied ? "已复制" : "复制"}
          </button>
        )}
      </div>
      {call && <pre className="inline-run-card-args" title={call}>{call}</pre>}
      {tool.status === "failed" && tool.reason && (
        <p className="inline-run-tool-reason">失败原因：{tool.reason}</p>
      )}
      {tool.paths && tool.paths.length > 0 && (
        <pre className="inline-run-command">{tool.paths.join("\n")}</pre>
      )}
      {tool.images && tool.images.length > 0 && (
        <div className="inline-run-images">
          {tool.images.map((image) => {
            const url = api.toolImageUrl(taskId, image.path);
            return (
              <button
                key={image.path}
                type="button"
                className="inline-run-image"
                onClick={() => window.open(url, "_blank", "noopener,noreferrer")}
                title={image.alt ?? image.path}
              >
                <img src={url} alt={image.alt ?? image.path.split(/[\\/]/).pop() ?? image.path} loading="lazy" />
              </button>
            );
          })}
        </div>
      )}
      {tool.content !== undefined
        ? tool.markdown
          ? <Markdown className="chat-markdown inline-run-markdown">{tool.content}</Markdown>
          : <pre className="inline-run-output inline-run-output-full">{tool.content}</pre>
        : tool.output && <pre className="inline-run-output">{clipOutput(tool.output)}</pre>}
    </div>
  );
}

function clipPreview(text: string): string {
  const single = firstLine(text);
  return single.length > 72 ? `${single.slice(0, 72)}…` : single;
}

function firstLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function runDuration(runs: TaskView["runs"], now: number): number | null {
  let total = 0;
  let seen = false;
  for (const run of runs) {
    if (!run.startedAt) continue;
    const start = Date.parse(run.startedAt);
    const end = run.endedAt ? Date.parse(run.endedAt) : now;
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    total += Math.max(0, end - start);
    seen = true;
  }
  return seen ? total : null;
}

function elapsedSince(startedAt: string, now: number): number | null {
  const start = Date.parse(startedAt);
  return Number.isFinite(start) ? Math.max(0, now - start) : null;
}

function isRetiredTaskNotice(text: string): boolean {
  return /执行预算|本轮执行预算|预算已触顶|budgetExhaustion|Unknown event type:\s*job\.|未知事件类型[：:]\s*job\./i.test(text);
}

/** Older interrupted runs only stored the reason on RunRecord.failure. */
function lastRunFailure(view: TaskView | undefined): TaskView["task"]["error"] {
  if (!view) return null;
  const runs = [...view.runs].sort((left, right) => {
    const leftAt = Date.parse(left.startedAt ?? left.createdAt);
    const rightAt = Date.parse(right.startedAt ?? right.createdAt);
    return (Number.isFinite(leftAt) ? leftAt : 0) - (Number.isFinite(rightAt) ? rightAt : 0);
  });
  const failure = runs[runs.length - 1]?.failure ?? null;
  return failure && failure.message ? failure : null;
}

// 清单以最新一次 todos 事件为准，整体替换，不累加历史。
export function latestTodos(events: TaskView["events"]): TodoChecklistItem[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.type !== "task.progress") continue;
    const payload = event.payload as { kind?: string; detail?: TaskProgressDetail } | null;
    if (payload?.kind !== "todos" || !Array.isArray(payload.detail?.todos)) continue;
    return payload.detail.todos;
  }
  return [];
}

export function collectEntries(events: TaskView["events"], expectedOutputs: readonly string[] = []): Entry[] {
  const entries: Entry[] = [];
  const pendingTools = new Map<string, ToolDetail[]>();
  // 每个交付物只完整展示一次，之后的写入默认折叠。
  const shownFiles = new Set<string>();
  let lastLabel: Extract<Entry, { type: "label" }> | null = null;

  const pushNarration = (text: string, eventId: string) => {
    for (const part of parseNarration(text, eventId)) {
      if (part.type === "narration" && lastEntryText(entries) === part.text) continue;
      entries.push(part);
      // A following tool call still belongs to the most recent label even
      // when narration text sits between the label and the call.
      if (part.type === "label") lastLabel = part;
    }
  };

  const attachTool = (tool: ToolDetail) => {
    supersedePreview(tool.name);
    if (lastLabel && lastLabel.tools.length === 0) {
      lastLabel.tools.push(tool);
      lastLabel = null;
      return;
    }
    entries.push({ type: "label", key: `tool:${tool.key}`, text: tool.title, tools: [tool] });
  };

  // 真实调用（开始或完成）到达后，把同名「参数生成中」的占位行标掉。
  const supersedePreview = (name: string | undefined) => {
    if (!name) return;
    for (const entry of entries) {
      if (entry.type !== "label") continue;
      for (const item of entry.tools) {
        if (item.preview && item.name === name) item.superseded = true;
      }
    }
  };

  for (const event of events) {
    if (event.type !== "task.progress") continue;
    const payload = event.payload as { kind?: string; message?: string; detail?: TaskProgressDetail } | null;
    if (!payload) continue;
    const kind = typeof payload.kind === "string" ? payload.kind : "";
    const detail = payload.detail;
    const message = typeof payload.message === "string" ? payload.message.trim() : "";

    if (kind === "todos") continue;
    const rawNarration = narrationText(kind, detail, message);
    const narration = rawNarration ? stripPlanContext(rawNarration) : null;
    if (isRetiredTaskNotice(narration ?? message)) continue;
    if (narration) {
      pushNarration(narration, event.id);
      continue;
    }
    if (detail?.title && PLAN_CONTROL_TOOLS.has(detail.title)) continue;

    if (kind === "error") {
      entries.push({ type: "error", key: `err:${event.id}`, text: message || "执行出现错误" });
      continue;
    }
    if (kind === "notice" || kind === "retry" || kind === "stall") {
      pushSystem(entries, event.id, message || "运行状态已更新");
      continue;
    }
    if (kind === "context") {
      pushSystem(entries, event.id, message || "整理上下文，继续推进");
      continue;
    }
    if (kind === "budget" || kind === "turn" || kind === "dsh.start" || kind === "dsh.done" || kind === "dsh.resume" || kind === "dsh.assistant.attempt") {
      continue;
    }
    if (kind === "reasoning") {
      const text = typeof detail?.text === "string" && detail.text.trim() ? detail.text.trim() : message;
      if (text) entries.push({ type: "reasoning", key: `reasoning:${event.id}`, text });
      continue;
    }
    if (kind === "tool.preview") {
      const name = detail?.title;
      const args = typeof detail?.command === "string" ? detail.command : message;
      // 同一工具的参数增量会连发多条，只保留最新的那条占位行。
      supersedePreview(name ?? "");
      entries.push({
        type: "label",
        key: `preview:${event.id}`,
        text: name ?? "工具",
        tools: [{
          key: `preview:${event.id}`,
          title: name ?? "工具",
          ...(name ? { name } : {}),
          ...(args ? { args } : {}),
          status: "running",
          preview: true
        }]
      });
      continue;
    }

    const progress = toolFromProgress(kind, detail, message, event.id, shownFiles, expectedOutputs);
    if (!progress) continue;
    supersedePreview(progress.tool.name);
    if (progress.phase === "start") {
      const list = pendingTools.get(progress.pairKey) ?? [];
      list.push(progress.tool);
      pendingTools.set(progress.pairKey, list);
      continue;
    }
    if (progress.phase === "done") {
      const list = pendingTools.get(progress.pairKey) ?? [];
      const started = progress.pairKey === "dsh-tool" ? list.shift() : list.pop();
      if (list.length === 0) pendingTools.delete(progress.pairKey);
      attachTool(started ? mergeToolDetails(started, progress.tool) : progress.tool);
      continue;
    }
    attachTool(progress.tool);
  }

  return entries.filter((entry) => !(entry.type === "label" && entry.tools.every((tool) => tool.superseded)));
}

function pushSystem(entries: Entry[], eventId: string, text: string): void {
  const previous = entries[entries.length - 1];
  if (previous?.type === "system" && previous.text === text) return;
  entries.push({ type: "system", key: `sys:${eventId}`, text });
}

function mergeToolDetails(started: ToolDetail, finished: ToolDetail): ToolDetail {
  return {
    ...started,
    ...(finished.output ? { output: finished.output } : {}),
    ...(finished.content !== undefined ? { content: finished.content } : {}),
    ...(finished.markdown ? { markdown: true } : {}),
    ...(finished.autoExpand ? { autoExpand: true } : {}),
    ...(finished.status ? { status: finished.status } : {}),
    ...(finished.reason ? { reason: finished.reason } : {}),
    ...(finished.errorCode ? { errorCode: finished.errorCode } : {}),
    ...(finished.images && finished.images.length > 0 ? { images: finished.images } : {}),
    ...(finished.durationMs !== undefined ? { durationMs: finished.durationMs } : {}),
    ...(finished.exitCode !== undefined ? { exitCode: finished.exitCode } : {})
  };
}

function lastEntryText(entries: Entry[]): string | null {
  const last = entries[entries.length - 1];
  return last?.type === "narration" ? last.text : null;
}

function narrationText(kind: string, detail: TaskProgressDetail | undefined, message: string): string | null {
  if (detail?.eventType === "assistant.message" && detail.text) return detail.text;
  if (detail?.eventType === "item.completed" && detail.itemType === "agent_message" && detail.text) return detail.text;
  if (kind === "dsh.assistant" && message) return message;
  return null;
}

function toolFromProgress(
  kind: string,
  detail: TaskProgressDetail | undefined,
  message: string,
  eventId: string,
  shownFiles: Set<string>,
  expectedOutputs: readonly string[]
): { phase: "start" | "done" | "single"; pairKey: string; tool: ToolDetail } | null {
  if (detail?.eventType === "tool.started") {
    const command = commandFromInput(detail.input);
    const args = argsText(detail.input);
    const write = writePreview(detail.input, shownFiles, expectedOutputs);
    return {
      phase: "start",
      pairKey: detail.title ?? message,
      tool: {
        key: eventId,
        title: humanToolTitle(detail.title, message, write.file),
        ...(detail.title ? { name: detail.title } : {}),
        ...(args ? { args } : {}),
        ...(command ? { command } : {}),
        ...(write.file ? { file: write.file } : {}),
        ...(write.content !== undefined ? { content: write.content } : {}),
        ...(write.markdown ? { markdown: true } : {}),
        ...(write.autoExpand ? { autoExpand: true } : {})
      }
    };
  }
  if (detail?.eventType === "tool.finished") {
    const plan = /submit_plan|提交计划/i.test(detail.title ?? "") ? planOutputMarkdown(detail.output) : null;
    return {
      phase: "done",
      pairKey: detail.title ?? message,
      tool: {
        key: eventId,
        title: humanToolTitle(detail.title, message),
        ...(detail.title ? { name: detail.title } : {}),
        ...(plan ? { content: plan, markdown: true, autoExpand: true } : {}),
        ...(detail.status === "failed" && detail.output ? { reason: firstLine(detail.output).slice(0, 160) } : {}),
        ...(detail.errorCode ? { errorCode: detail.errorCode } : {}),
        ...(detail.images && detail.images.length > 0 ? { images: detail.images } : {}),
        ...(detail.output ? { output: detail.output } : {}),
        ...(detail.status ? { status: detail.status } : {}),
        ...(detail.durationMs !== undefined ? { durationMs: detail.durationMs } : {}),
        ...(detail.exitCode !== undefined ? { exitCode: detail.exitCode } : {})
      }
    };
  }
  if (detail?.eventType === "item.completed") {
    if (detail.itemType === "reasoning" || detail.itemType === "agent_message" || detail.itemType === "todo_list") return null;
    return {
      phase: "single",
      pairKey: eventId,
      tool: {
        key: eventId,
        title: humanToolTitle(detail.title, message),
        ...(detail.title ? { name: detail.title } : {}),
        ...(detail.command ? { command: detail.command } : {}),
        ...(detail.output ? { output: detail.output } : {}),
        ...(detail.status ? { status: detail.status } : {}),
        ...(detail.exitCode !== undefined ? { exitCode: detail.exitCode } : {}),
        ...(detail.paths && detail.paths.length > 0 ? { paths: detail.paths } : {})
      }
    };
  }
  if (kind === "dsh.tool.call") {
    const name = toolNameFromMessage(message);
    return {
      phase: "start",
      pairKey: "dsh-tool",
      tool: {
        key: eventId,
        title: humanToolTitle(undefined, message.replace(/^调用工具：/, "工具")),
        ...(name ? { name } : {}),
        ...(detail?.command ? { args: detail.command } : {}),
        ...(detail?.command ? { command: detail.command } : {})
      }
    };
  }
  if (kind === "dsh.tool.result") {
    return {
      phase: "done",
      pairKey: "dsh-tool",
      tool: { key: eventId, title: "工具", ...(message ? { output: message } : {}) }
    };
  }
  return null;
}

function humanToolTitle(title: string | undefined, message: string, file?: string): string {
  const raw = file ? `写入 ${fileBaseName(file)}` : message || title || "执行一步";
  // Keep the row to an action category; paths, queries and command text stay
  // inside the expandable detail.
  const text = raw.split("：")[0]?.trim() || raw;
  return text.length > LABEL_LIMIT ? `${text.slice(0, LABEL_LIMIT)}…` : text;
}

interface WritePreview {
  file?: string;
  content?: string;
  markdown?: boolean;
  autoExpand?: boolean;
}

/**
 * `write_file` 的入参里带着完整正文，`apply_patch` 带着补丁正文。
 * 交付物（result.md 或 expectedOutputs 里的文件）第一次出现时标记为自动展开，
 * 同一任务里后续写入只保留正文、默认折叠。
 */
function writePreview(
  input: unknown,
  shownFiles: Set<string>,
  expectedOutputs: readonly string[]
): WritePreview {
  if (!input || typeof input !== "object") return {};
  const record = input as Record<string, unknown>;
  const patch = typeof record.patch === "string" ? record.patch : null;
  const file = typeof record.path === "string" ? record.path : patchTargetPath(patch);
  const content = typeof record.content === "string" ? record.content : patch ?? undefined;
  if (content === undefined) return {};
  const preview: WritePreview = { content };
  if (!file) return preview;
  preview.file = file;
  if (!patch && /\.mdx?$/i.test(file)) preview.markdown = true;
  if (!isDeliverablePath(file, expectedOutputs)) return preview;
  const key = normalizePathKey(file);
  if (shownFiles.has(key)) return preview;
  shownFiles.add(key);
  preview.autoExpand = true;
  return preview;
}

/** `submit_plan` returns "计划已写入 <path>。" followed by the raw plan; keep only the plan. */
function planOutputMarkdown(output?: string): string | null {
  const text = stripPlanContext((output ?? "").replace(/\r\n/g, "\n"));
  if (!text) return null;
  if (/^计划已写入[^\n]*\n/.test(text)) {
    const rest = text.replace(/^计划已写入[^\n]*\n+/, "").trim();
    return rest || null;
  }
  const firstHeading = text.search(/^#{1,6}\s/m);
  return firstHeading > 0 ? text.slice(firstHeading).trim() : text;
}

/** Drop the runtime's internal <active_plan> block before it reaches the UI. */
function stripPlanContext(text: string): string {
  return text
    .replace(/<active_plan>[\s\S]*?<\/active_plan>/gi, "")
    .replace(/<active_plan>[\s\S]*$/gi, "")
    .trim();
}

function patchTargetPath(patch: string | null): string | undefined {  if (!patch) return undefined;
  const match = /^\*\*\*\s+(?:Update|Add) File:\s*(.+)$/m.exec(patch);
  return match?.[1]?.trim() || undefined;
}

function isDeliverablePath(file: string, expectedOutputs: readonly string[]): boolean {
  const normalized = normalizePathKey(file);
  const base = fileBaseName(normalized);
  if (base === "result.md") return true;
  return expectedOutputs.some((item) => {
    const want = normalizePathKey(item);
    return want === normalized || want === base;
  });
}

function normalizePathKey(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}

function fileBaseName(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

function commandFromInput(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;
  if (typeof record.command === "string") return record.command;
  if (typeof record.path === "string") return record.path;
  return undefined;
}

/** 工具入参折成单行原始文本，用于展开卡片的第一行（形状接近 `Grep {…}`）。 */
function argsText(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  if (typeof input === "string") {
    const single = firstLine(input);
    return single ? single.slice(0, 600) : undefined;
  }
  try {
    const text = JSON.stringify(input);
    return text && text !== "{}" && text !== "[]" ? text.slice(0, 600) : undefined;
  } catch {
    return undefined;
  }
}

function toolNameFromMessage(message: string): string | undefined {
  const match = /^调用工具[:：]\s*(.+)$/.exec(message);
  return match?.[1]?.trim() || undefined;
}

function parseNarration(text: string, baseKey: string): Array<Extract<Entry, { type: "narration" | "label" }>> {
  const parts: Array<Extract<Entry, { type: "narration" | "label" }>> = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let buffer: string[] = [];
  let index = 0;
  const flush = () => {
    const paragraph = buffer.join("\n").trim();
    buffer = [];
    if (paragraph) parts.push({ type: "narration", key: `${baseKey}:p${index++}`, text: paragraph });
  };
  for (const line of lines) {
    const match = /^\s*(?:\*\*)?[▸▶►]\s*(.+?)\s*(?:\*\*)?$/.exec(line);
    if (match?.[1]) {
      flush();
      const label = match[1].trim();
      if (label) {
        parts.push({
          type: "label",
          key: `${baseKey}:l${index++}`,
          text: label.length > LABEL_LIMIT ? `${label.slice(0, LABEL_LIMIT)}…` : label,
          tools: []
        });
      }
      continue;
    }
    buffer.push(line);
  }
  flush();
  return parts;
}

function clipOutput(text: string): string {
  return text.length > DETAIL_OUTPUT_LIMIT ? `${text.slice(0, DETAIL_OUTPUT_LIMIT)}\n…` : text;
}
