import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { GoalBar } from "../../components/GoalBar.tsx";
import { CreationModeToggle } from "../../components/CreationModeToggle.tsx";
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
import { PluginSlot } from "../../lib/plugin-contributions.tsx";
import type {
  ChatAttachment,
  ChatMessageRecord,
  ConversationDetail,
  ConversationListItem,
  ConversationSettings,
  ConversationSettingsPatch,
  ExecutorId,
  PermissionProfile,
  PlanActionName,
  ReasoningCapabilityView,
  ReasoningEffort,
  TaskFollowUpMode,
  TaskResumeReference
} from "../../lib/types.ts";

const PENDING_SETTINGS: ConversationSettings = {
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

import { EFFORT_ORDER, mcpServerDescription, EFFORT_META, reasoningEffortLabel, effortNativeLabel, formatTokens, isImageAttachment, ChatBubble, AssistantBubble, ChatNotice } from "./ChatPageParts.tsx";

export function ChatPageView({ page }: { page: Record<string, any> }) {
  const { queryClient, selection, bottomRef, composerRef, workspacePreview, currentGoal, hasActiveGoal, currentPlan, activeMode, activeModeOption, mcpServersQuery, skills, mcpServers, selectedSkill, selectedMcpServers, slashMatches, slashOpen, installSkillMutation, mcpSearchMutation, installMcpMutation, probeMcpMutation, toggleMcpMutation, deleteMcpMutation, tasks, conversationTasks, latestNativeTaskId, current, projects, activeProject, conversationSettings, settingsReady, visibleMessages, runs, queuedTask, pausedTask, timeline, openPreview, closePreview, executorViews, executorAvailability, executorReady, selectedExecutorId, selectedExecutor, selectedExecutorName, selectedExecutorUnavailable, visibleExecutorIds, selectedExecutorVisible, configured, capability, teamCapability, teamUnavailable, teamModeLabel, teamNote, teamToggleDisabled, installTeamMutation, selectedBinding, compatibleModelProfiles, isWorking, controlState, primaryControlDisabled, primaryControlTitle, modelName, providerName, reasoningEffort, contextWindowTokens, usageUnknown, usedTokens, contextPercent, contextPercentLabel, contextCompactAt, contextBreakdownRows, contextUsageLabel, contextTitle, conversationId, messages, input, setInput, attachments, setAttachments, uploading, sending, streaming, streamingStatus, reasoning, setGoalMode, goalDialogOpen, setGoalDialogOpen, goalSettings, setGoalSettings, goalBusy, goalManageMode, setGoalManageMode, setPlanMode, planDialogOpen, setPlanDialogOpen, planBusy, queue, setQueue, chatExecutions, error, setError, pendingProjectId, setPendingProjectId, panelOpen, workspaceWidth, setWorkspaceWidth, workspaceTabs, activePreviewKey, setActivePreviewKey, draggingFiles, selectedSkillId, setSelectedSkillId, selectedMcpServerIds, setSelectedMcpServerIds, mcpPanelOpen, setMcpPanelOpen, skillPanelOpen, setSkillPanelOpen, skillQuery, setSkillQuery, skillSourceInput, setSkillSourceInput, skillRegistry, skillRegistryQuery, skillRegistryBusy, mcpQuery, setMcpQuery, mcpNotice, setMcpNotice, mcpInstallCandidate, setMcpInstallCandidate, mcpInstallValues, slashIndex, modelMenuOpen, setModelMenuOpen, savingEffort, isCancelling, isPausing, isResuming, switchingModel, isLeavingProject, contextUsage, skillInstallRequest, setSkillInstallRequest, skillNotice, setSkillNotice, searchSkillRegistry, openWorkspace, beginWorkspaceResize, moveWorkspaceResize, endWorkspaceResize, nudgeWorkspaceResize, closeWorkspace, toggleAgentMode, choosePermissionProfile, chooseExecutor, changeReasoningEffort, changeModel, onComposerPaste, onComposerDragEnter, onComposerDragOver, onComposerDragLeave, onComposerDrop, exitToBuildMode, runGoalAction, runPlanAction, send, cancelQueuedTask, leaveProjectConversation, onComposerKeyDown, chooseSkill, chooseMcpServer, toggleMcpServer, runMcpSearch, beginMcpInstall, setMcpInstallValue, submitMcpInstall, removeMcpServer, chooseComposerCommand, onPrimaryControl, failedOutgoing, resendLast } = page;
  return (
    <div
      className={`chat-layout ${panelOpen ? "with-workspace" : ""}`}
      style={panelOpen ? { gridTemplateColumns: `minmax(0, 1fr) ${workspaceWidth}px` } : undefined}
    >
      <section
        className={`chat-main${draggingFiles ? " drag-active" : ""}`}
        onDragEnter={onComposerDragEnter}
        onDragOver={onComposerDragOver}
        onDragLeave={onComposerDragLeave}
        onDrop={onComposerDrop}
      >
        {draggingFiles && (
          <div className="chat-drop-overlay" role="status" aria-live="polite">
            <Paperclip size={22} />
            <strong>松开即可添加到当前会话</strong>
            <span>支持 Markdown、PDF、图片等任意文件，单文件不超过 25 MB</span>
          </div>
        )}
        <header className="chat-header">
          <div className="chat-title-group">
            <span className="chat-header-mark" aria-hidden="true"><Folder size={16} /></span>
            <h1>{current?.title ?? "新对话"}</h1>
            {activeProject && (
              <>
                <span className="chat-project-chip" title={activeProject.path}>
                  <Folder size={12} />
                  <span className="chat-project-name">{activeProject.name}</span>
                  <code className="chat-project-path">{activeProject.path}</code>
                </span>
                {activeProject.kind === "git" && (activeProject.currentBranch || activeProject.defaultBranch) && (
                  <span className="chat-branch-chip" title={activeProject.currentBranch ?? activeProject.defaultBranch ?? ""}>
                    <GitBranch size={12} />
                    <span>{activeProject.currentBranch ?? activeProject.defaultBranch}</span>
                  </span>
                )}
                {(current?.projectId || pendingProjectId) && (
                  <button
                    type="button"
                    className="chat-project-exit"
                    onClick={() => void leaveProjectConversation()}
                    disabled={selection.busy || isLeavingProject}
                    title="退出项目并打开普通对话"
                    aria-label="退出项目并打开普通对话"
                  >
                    {isLeavingProject ? <Loader2 size={12} className="spin" /> : <X size={12} />}
                  </button>
                )}
              </>
            )}
          </div>
          <button
            type="button"
            className="icon-button chat-artifacts-button"
            onClick={openWorkspace}
            title="查看对话产物"
            aria-label="查看对话产物"
          >
            <PanelRightOpen size={16} />
          </button>
        </header>

        <div className="chat-scroll">
          <div className="message-list">
            {currentPlan && (
              <PlanBar
                view={currentPlan}
                busy={planBusy}
                onAction={(action) => void runPlanAction(action)}
                onOpen={() => setPlanDialogOpen(true)}
              />
            )}
            {currentGoal && (
              <GoalBar
                view={currentGoal}
                busy={goalBusy}
                onAction={(action) => void runGoalAction(action)}
                onManage={setGoalManageMode}
              />
            )}
            {isCancelling && (
              <div className="chat-stopping">
                <Loader2 size={16} className="spin" />
                <span>正在停止任务，请稍候……</span>
              </div>
            )}
            {!configured && (
              <ChatNotice icon={<Settings2 size={15} />} tone="warn">
                当前执行器尚未绑定模型。请到<Link to="/settings">设置</Link>绑定兼容的模型档案后再发送消息。
              </ChatNotice>
            )}
            {!executorReady && (
              <ChatNotice icon={<Settings2 size={15} />} tone="warn">
                当前没有可用的执行器，无法执行。到<Link to="/settings">设置</Link>查看连接诊断。
              </ChatNotice>
            )}
            {visibleMessages.length === 0 && runs.length === 0 && !streaming && !sending && (
              <div className="chat-empty">
                <div className="chat-empty-mark"><Sparkles size={20} /></div>
                <h2>{activeProject ? `你想在 ${activeProject.name} 中构建什么？` : "你想让 Hearth 帮你完成什么？"}</h2>
                <p>
                  {activeProject
                    ? "描述目标、贴一段报错，或让我先看看现有代码。"
                    : "描述你的目标，Hearth 会规划、执行并交付结果。"}
                </p>
              </div>
            )}
            {timeline.map((item: any) => item.kind === "message" ? (
              <ChatBubble
                key={item.key}
                message={item.message}
                execution={chatExecutions[item.message.id]}
                onPreview={openPreview}
              />
            ) : (
              <Suspense key={item.key} fallback={<span className="inline-run-placeholder" aria-hidden="true" />}>
                <InlineRun task={item.task} />
              </Suspense>
            ))}
            <PluginSlot slot="chat.tool.views" className="chat-plugin-tool-views" />
            <PluginSlot slot="chat.message.cards" className="chat-plugin-message-cards" />
            {sending && (
              <div className="typing-row run-status-row" role="status" aria-live="polite">
                <Loader2 size={14} className="spin" />
                <span>{streamingStatus || "正在执行中…"}</span>
              </div>
            )}
            {(streaming || reasoning) && <AssistantBubble content={streaming} reasoning={reasoning} streaming />}
            <div ref={bottomRef} />
          </div>
        </div>

        <div className="composer-wrap">
          {!conversationId && projects.length > 0 && (
            <div className="composer-project-row">
              <label className="composer-project">
                <Folder size={13} />
                <select
                  value={pendingProjectId ?? ""}
                  onChange={(event) => setPendingProjectId(event.target.value || null)}
                  disabled={sending}
                  aria-label="选择项目"
                >
                  <option value="">不绑定项目</option>
                  {projects.map((project: any) => (
                    <option key={project.id} value={project.id} disabled={!project.available}>
                      {project.name} — {project.path}{project.kind === "git" ? "" : " · 文件夹"}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="composer-tools">
            <div className="composer-model-wrap">
              <button
                type="button"
                className="composer-model"
                onClick={() => setModelMenuOpen((open: any) => !open)}
                aria-expanded={modelMenuOpen}
                title={`${modelName} · 推理强度 ${reasoningEffortLabel(reasoningEffort)}`}
              >
                <Brain size={13} />
                <span className="composer-model-name">{modelName}</span>
                <span className="composer-effort">{reasoningEffortLabel(reasoningEffort)}</span>
                {savingEffort || switchingModel ? <Loader2 size={11} className="spin" /> : <ChevronDown size={12} />}
              </button>
              {contextPercent > 0 && (
                <button
                  type="button"
                  className="composer-context"
                  onClick={() => setModelMenuOpen(true)}
                  title={contextTitle}
                  aria-label={contextTitle}
                >
                  <Gauge size={12} />
                  {usageUnknown ? "—" : contextPercentLabel}
                </button>
              )}
              {modelMenuOpen && (
                <>
                  <button type="button" className="composer-model-backdrop" aria-label="关闭模型设置" onClick={() => setModelMenuOpen(false)} />
                  <div className="composer-model-popover" role="dialog" aria-label="模型与推理强度">
                    <div className="model-popover-head">
                      <Brain size={14} />
                      <span>模型与推理</span>
                    </div>
                    <div className="model-popover-identity">
                      <strong>{modelName}</strong>
                      <span>{providerName || "当前执行器未绑定模型"}</span>
                    </div>
                    <div className="model-profile-section">
                      <span className="model-profile-label">模型档案</span>
                      <div className="model-profile-list" role="listbox" aria-label="模型档案">
                        {compatibleModelProfiles.map((profile: any) => {
                          const active = profile.id === selectedBinding?.profileId;
                          return (
                            <button
                              key={profile.id}
                              type="button"
                              role="option"
                              aria-selected={active}
                              className={`model-profile-option${active ? " active" : ""}`}
                              disabled={switchingModel || savingEffort}
                              onClick={() => void changeModel(profile.id)}
                            >
                              <span>
                                <strong>{profile.name}</strong>
                                <small>{profile.model} · {profile.providerName}</small>
                              </span>
                              {switchingModel && !active
                                ? <Loader2 size={13} className="spin" />
                                : active ? <Check size={13} /> : null}
                            </button>
                          );
                        })}
                        {compatibleModelProfiles.length === 0 && (
                          <p className="model-profile-empty">这个执行器还没有兼容的模型档案。</p>
                        )}
                      </div>
                    </div>
                    <div className="model-effort-grid" role="group" aria-label="推理强度">
                      {(capability?.levels ?? EFFORT_ORDER).map((effort: any) => (
                        <button
                          key={effort}
                          type="button"
                          className={`model-effort-option${effort === reasoningEffort ? " active" : ""}${effort === capability?.defaultLevel ? " recommended" : ""}`}
                          aria-pressed={effort === reasoningEffort}
                          title={effortNativeLabel(capability, effort)}
                          disabled={savingEffort || switchingModel || !configured}
                          onClick={() => changeReasoningEffort(effort)}
                        >
                          {EFFORT_META[effort as ReasoningEffort].label}
                          {effort === capability?.defaultLevel ? <span className="effort-default-dot" aria-hidden="true" /> : null}
                        </button>
                      ))}
                    </div>
                    {capability ? (
                      <p className="model-effort-hint">
                        {capability.note}
                        {!capability.levels.includes(reasoningEffort)
                          ? ` 当前“${EFFORT_META[reasoningEffort as ReasoningEffort].label}”该模型不支持，请求时会自动映射。`
                          : ""}
                        {savingEffort ? " · 保存中" : ""}
                      </p>
                    ) : (
                      <p className="model-effort-hint">
                        {EFFORT_META[reasoningEffort as ReasoningEffort].description}{savingEffort ? " · 保存中" : ""}
                      </p>
                    )}
                    <div className="model-popover-context">
                      <span>上下文窗口</span>
                      <strong>{formatTokens(contextWindowTokens)}</strong>
                    </div>
                    <div className="model-context-usage">
                      <div className="model-context-usage-head">
                        <span>{usageUnknown ? "已用 —" : `已用 ${formatTokens(usedTokens)}`}</span>
                        <strong>{usageUnknown ? "等待实测" : contextPercentLabel}</strong>
                      </div>
                      <div className="model-context-bar" aria-hidden="true">
                        <span style={{ width: `${contextPercent}%` }} />
                      </div>
                      {contextBreakdownRows.map(([label, tokens]: [any, any]) => (
                        <div key={label} className="model-context-row">
                          <span>{label}</span>
                          <strong>{formatTokens(tokens)}</strong>
                        </div>
                      ))}
                      {contextUsage?.scope === "task" && latestNativeTaskId && (
                        <button
                          type="button"
                          className="model-context-row model-context-action"
                          onClick={() => {
                            setModelMenuOpen(false);
                            openPreview({
                              name: "系统上下文.md",
                              url: api.taskSystemContextUrl(latestNativeTaskId),
                              mimeType: "text/markdown",
                              bytes: null
                            });
                          }}
                          title="查看本轮实际发送给模型的系统提示词原文"
                        >
                          <span>查看系统提示词原文</span>
                          <strong>打开</strong>
                        </button>
                      )}
                      <p>{contextUsageLabel}。已用为本轮实际输入；到达窗口 80%（{formatTokens(contextCompactAt)}）自动压缩。</p>
                      <p>系统提示词包含身份与执行契约、工具说明、环境权限和任务约束；点击上方“查看原文”可核对逐段内容。</p>
                    </div>
                    <p className="model-popover-note">调整会立即生效，并在所有对话中保持。</p>
                  </div>
                </>
              )}
            </div>
            {activeMode !== "full" && (
              <div className="composer-mode-wrap">
                <button
                  type="button"
                  className={`composer-mode-chip mode-${activeMode}`}
                  aria-label={`当前模式：${activeModeOption.label}，点击退出当前模式`}
                  title={`当前模式：${activeModeOption.label}。点 × 退出模式，输入 / 切换模式。`}
                  onClick={() => {
                    if (activeMode === "goal") setGoalManageMode("contract");
                    else setPlanDialogOpen(true);
                  }}
                >
                  {activeMode === "plan" ? <ClipboardList size={14} /> : <Crosshair size={14} />}
                  <span>{activeModeOption.label}</span>
                </button>
                <button
                  type="button"
                  className="composer-mode-clear"
                  aria-label="退出当前模式"
                  title="退出当前模式，回到普通对话"
                  disabled={planBusy || goalBusy}
                  onClick={() => void exitToBuildMode("退出当前执行模式")}
                >
                  {(planBusy || goalBusy) ? <Loader2 size={11} className="spin" /> : <X size={11} />}
                </button>
              </div>
            )}
            <label className="composer-executor" title={selectedExecutorUnavailable ? selectedExecutor?.health.issues.join("；") : "锁定执行器后不会自动切换"}>
              <select
                value={selectedExecutorId}
                onChange={(event) => chooseExecutor(event.target.value as ExecutorId | "")}
                disabled={!settingsReady || sending || visibleExecutorIds.length === 0}
                aria-label="选择执行器"
              >
                {!selectedExecutorVisible && (
                  <option value={selectedExecutorId} disabled>
                    {selectedExecutorName} · 不可用
                  </option>
                )}
                {visibleExecutorIds.map((id: any) => {
                  const view = executorViews.find((executor: any) => executor.id === id);
                  return (
                    <option key={id} value={id}>
                      {view?.name ?? executorLabel(id)}{executorAvailability[id] ? "" : " · 不可用"}
                    </option>
                  );
                })}
              </select>
            </label>
            {selectedExecutorUnavailable && (
              <span className="composer-executor-warning">{selectedExecutorName} 当前不可用，不会自动切换</span>
            )}
            <button
              type="button"
              className={`composer-agent-mode ${conversationSettings.agentMode === "team" ? "team" : "single"}${teamUnavailable ? " unavailable" : ""}`}
              onClick={toggleAgentMode}
              disabled={teamToggleDisabled}
              aria-pressed={conversationSettings.agentMode === "team"}
              title={conversationSettings.agentMode === "team"
                ? `${teamNote ?? "团队模式"} 点击切回单 Agent。`
                : teamUnavailable
                  ? `当前执行器团队不可用：${teamCapability?.reason ?? "未知原因"}`
                  : "单 Agent 模式：不注入委派工具，成本与延迟最低。点击切换到团队模式。"}
            >
              <Users size={13} />
              <span>{teamModeLabel}</span>
            </button>
            {teamNote && (
              <span className="composer-agent-mode-note">
                {teamNote}
                {teamCapability?.repair === "install-team-runtime" && (
                  <button
                    type="button"
                    className="composer-agent-mode-action"
                    onClick={() => installTeamMutation.mutate()}
                    disabled={installTeamMutation.isPending}
                  >
                    {installTeamMutation.isPending ? <Loader2 size={11} className="spin" /> : null}
                    {installTeamMutation.isPending ? "安装中" : "安装团队运行时"}
                  </button>
                )}
                {teamCapability?.repair === "update-executor" && (
                  <a className="composer-agent-mode-action" href="#executors">更新执行器</a>
                )}
              </span>
            )}
            <CreationModeToggle
              conversationId={conversationId}
              capabilityMode={conversationSettings.capabilityMode}
            />
            <label
              className="composer-executor"
              title="权限档位决定能力边界：只读只能读，工作区只限任务范围，受信任可整盘写入但网络按白名单，完全才默认开放网络。审批模式另外决定要不要问你。"
            >
              <select
                value={conversationSettings.permissionProfile ?? "workspace"}
                onChange={(event) => choosePermissionProfile(event.target.value as PermissionProfile)}
                disabled={!settingsReady || sending}
                aria-label="选择权限档位"
              >
                <option value="danger">完全权限</option>
                <option value="trusted">受信任</option>
                <option value="workspace">工作区可写</option>
                <option value="read-only">只读</option>
              </select>
            </label>
          </div>
          {skillNotice && (
            <div className="composer-skill-notice">
              <Sparkles size={14} />
              <span>{skillNotice}</span>
              <button className="icon-button" onClick={() => setSkillNotice(null)} aria-label="关闭提示"><X size={13} /></button>
            </div>
          )}
          {skillInstallRequest && (
            <div className="composer-skill-install">
              <div>
                <strong>安装这个技能？</strong>
                <span title={skillInstallRequest.source}>{skillInstallRequest.source}</span>
              </div>
              <div className="composer-skill-install-actions">
                <button type="button" className="ghost-button" onClick={() => setSkillInstallRequest(null)} disabled={installSkillMutation.isPending}>
                  取消
                </button>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => installSkillMutation.mutate(skillInstallRequest.source)}
                  disabled={installSkillMutation.isPending}
                >
                  {installSkillMutation.isPending ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
                  确认安装
                </button>
              </div>
            </div>
          )}
          {skillPanelOpen && (
            <section className="composer-mcp-panel composer-skill-panel" aria-label="技能">
              <div className="composer-mcp-header">
                <div>
                  <strong><Sparkles size={14} />技能</strong>
                  <span>安装到资料库，仅本轮任务使用所选技能。已选 {selectedSkill ? 1 : 0}/1</span>
                </div>
                <button className="icon-button" type="button" onClick={() => setSkillPanelOpen(false)} aria-label="关闭技能面板">
                  <X size={14} />
                </button>
              </div>
              <form
                className="composer-mcp-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  void searchSkillRegistry(skillQuery);
                }}
              >
                <Search size={14} />
                <input
                  value={skillQuery}
                  onChange={(event) => setSkillQuery(event.target.value)}
                  placeholder="搜索已安装技能或 GitHub，例如 pdf、browser、写周报"
                  aria-label="搜索技能"
                />
                <button type="submit" className="ghost-button" disabled={skillRegistryBusy || !skillQuery.trim()}>
                  {skillRegistryBusy ? <Loader2 size={13} className="spin" /> : <Search size={13} />}
                  搜索
                </button>
              </form>
              {skillNotice && (
                <div className="composer-mcp-notice">
                  <span>{skillNotice}</span>
                  <button className="icon-button" type="button" onClick={() => setSkillNotice(null)} aria-label="关闭提示"><X size={12} /></button>
                </div>
              )}
              <div className="composer-mcp-section">
                <div className="composer-mcp-section-title">
                  <strong>已安装</strong>
                  <span>点一行即可启用；也可在输入框用 / 直接召唤</span>
                </div>
                {skills.length === 0 ? (
                  <p className="composer-mcp-empty">还没有安装技能。搜索后一键安装，或直接对 Hearth 说“帮我安装 xxx 技能”。</p>
                ) : (
                  <div className="composer-mcp-grid">
                    {skills
                      .filter((skill: any) => {
                        const term = skillQuery.trim().toLocaleLowerCase();
                        if (!term || skillRegistryQuery) return true;
                        return `${skill.name} ${skill.descriptionZh ?? ""} ${skill.manifest.description ?? ""}`.toLocaleLowerCase().includes(term);
                      })
                      .map((skill: any) => {
                        const selected = selectedSkillId === skill.id;
                        return (
                          <div key={skill.id} className={`composer-mcp-server ${selected ? "selected" : ""}`}>
                            <button
                              type="button"
                              className="composer-mcp-select"
                              onClick={() => selected ? setSelectedSkillId(null) : chooseSkill(skill.id)}
                              aria-pressed={selected}
                              title={skill.descriptionZh ?? skill.manifest.description ?? skill.name}
                            >
                              <Sparkles size={14} />
                              <span>
                                <strong>{skill.name}</strong>
                                <small>{skill.descriptionZh ?? skill.manifest.description ?? "已安装的技能"}</small>
                              </span>
                              {selected && <Check size={14} />}
                            </button>
                            <div className="composer-mcp-actions">
                              <button
                                type="button"
                                onClick={() => void api.updateSkill(skill.id).then((result) => {
                                  setSkillNotice(result.changed ? `已更新「${skill.name}」。` : `「${skill.name}」已是最新版本。`);
                                  void queryClient.invalidateQueries({ queryKey: ["skills"] });
                                }).catch((error: unknown) => setSkillNotice(error instanceof Error ? error.message : "更新失败"))}
                                title="检查并更新"
                                aria-label={`更新 ${skill.name}`}
                              >
                                <RefreshCw size={12} />
                                更新
                              </button>
                              <button
                                type="button"
                                className="danger"
                                onClick={() => {
                                  if (!window.confirm(`从资料库移除技能“${skill.name}”？`)) return;
                                  void api.deleteSkill(skill.id).then(() => {
                                    if (selectedSkillId === skill.id) setSelectedSkillId(null);
                                    setSkillNotice(`已从资料库移除「${skill.name}」。`);
                                    void queryClient.invalidateQueries({ queryKey: ["skills"] });
                                  }).catch((error: unknown) => setSkillNotice(error instanceof Error ? error.message : "移除失败"));
                                }}
                                title="从资料库移除"
                                aria-label={`从资料库移除 ${skill.name}`}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
              {skillRegistryBusy || skillRegistry.length > 0 ? (
                <div className="composer-mcp-section">
                  <div className="composer-mcp-section-title">
                    <strong>GitHub 结果</strong>
                    <span>{skillRegistryBusy ? "正在搜索" : `${skillRegistry.length} 个候选`}</span>
                  </div>
                  {skillRegistryBusy ? (
                    <p className="composer-mcp-empty"><Loader2 size={12} className="spin" /> 正在搜索包含 SKILL.md 的仓库</p>
                  ) : (
                    <div className="composer-mcp-grid composer-mcp-results">
                      {skillRegistry.map((candidate: any) => (
                        <div key={`${candidate.repo}:${candidate.skillPath ?? ""}`} className="composer-mcp-candidate">
                          <div className="composer-mcp-candidate-head">
                            <div>
                              <strong>{candidate.repo}</strong>
                              <span>{candidate.skillPath ?? "仓库根目录"}{candidate.ref ? ` · ${candidate.ref}` : ""}</span>
                            </div>
                            <button
                              type="button"
                              className="ghost-button"
                              onClick={() => installSkillMutation.mutate(candidate.source)}
                              disabled={installSkillMutation.isPending}
                            >
                              {installSkillMutation.isPending ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                              安装
                            </button>
                          </div>
                          {candidate.description && <p>{candidate.description}</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
              <div className="composer-mcp-section">
                <div className="composer-mcp-section-title">
                  <strong>从地址安装</strong>
                  <span>GitHub 仓库、本地目录或 Skill 名称</span>
                </div>
                <form
                  className="composer-mcp-search"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!skillSourceInput.trim()) return;
                    installSkillMutation.mutate(skillSourceInput.trim());
                  }}
                >
                  <FileText size={14} />
                  <input
                    value={skillSourceInput}
                    onChange={(event) => setSkillSourceInput(event.target.value)}
                    placeholder="https://github.com/owner/repo 或 D:\\skills\\my-skill"
                    aria-label="技能来源"
                  />
                  <button type="submit" className="ghost-button" disabled={installSkillMutation.isPending || !skillSourceInput.trim()}>
                    {installSkillMutation.isPending ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
                    安装
                  </button>
                </form>
              </div>
            </section>
          )}
          {mcpPanelOpen && (
            <section className="composer-mcp-panel" aria-label="MCP 工具">
              <div className="composer-mcp-header">
                <div>
                  <strong><Plug size={14} />MCP 工具</strong>
                  <span>安装到资料库，仅为本轮任务连接所选服务器。已选 {selectedMcpServerIds.length}/{MAX_SELECTED_MCP_SERVERS}</span>
                </div>
                <button className="icon-button" type="button" onClick={() => setMcpPanelOpen(false)} aria-label="关闭 MCP 工具">
                  <X size={14} />
                </button>
              </div>
              <form
                className="composer-mcp-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  runMcpSearch();
                }}
              >
                <Search size={14} />
                <input
                  value={mcpQuery}
                  onChange={(event) => setMcpQuery(event.target.value)}
                  placeholder="搜索 MCP Registry，例如 github、browser、database"
                  aria-label="搜索 MCP Registry"
                />
                <button type="submit" className="ghost-button" disabled={mcpSearchMutation.isPending || !mcpQuery.trim()}>
                  {mcpSearchMutation.isPending ? <Loader2 size={13} className="spin" /> : <Search size={13} />}
                  搜索
                </button>
              </form>
              {mcpNotice && (
                <div className="composer-mcp-notice">
                  <span>{mcpNotice}</span>
                  <button className="icon-button" type="button" onClick={() => setMcpNotice(null)} aria-label="关闭提示"><X size={12} /></button>
                </div>
              )}
              <div className="composer-mcp-section">
                <div className="composer-mcp-section-title">
                  <strong>已安装</strong>
                  {mcpServersQuery.isFetching && <Loader2 size={12} className="spin" />}
                </div>
                {mcpServers.length === 0 ? (
                  <p className="composer-mcp-empty">还没有安装 MCP 服务器。搜索 Registry 后一键安装。</p>
                ) : (
                  <div className="composer-mcp-grid">
                    {mcpServers.map((server: any) => {
                      const selected = selectedMcpServerIds.includes(server.id);
                      const ready = server.enabled && server.status === "ready";
                      return (
                        <div key={server.id} className={`composer-mcp-server ${selected ? "selected" : ""}`}>
                          <button
                            type="button"
                            className="composer-mcp-select"
                            onClick={() => toggleMcpServer(server)}
                            disabled={!ready}
                            aria-pressed={selected}
                          >
                            <Plug size={14} />
                            <span>
                              <strong>{server.name}</strong>
                              <small>{ready ? `${server.tools.length} 个工具 · 可用` : server.enabled ? `连接异常 · ${server.error ?? "未就绪"}` : "已停用"}</small>
                            </span>
                            {selected && <Check size={14} />}
                          </button>
                          <div className="composer-mcp-actions">
                            {!ready && server.enabled && (
                              <button
                                type="button"
                                onClick={() => probeMcpMutation.mutate(server.id)}
                                disabled={probeMcpMutation.isPending || toggleMcpMutation.isPending || deleteMcpMutation.isPending}
                                title="重试连接"
                                aria-label={`重新连接 ${server.name}`}
                              >
                                {probeMcpMutation.isPending ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
                                重试
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => toggleMcpMutation.mutate({ server, enabled: !server.enabled })}
                              disabled={toggleMcpMutation.isPending || deleteMcpMutation.isPending}
                              title={server.enabled ? "停用" : "启用"}
                              aria-label={`${server.enabled ? "停用" : "启用"} ${server.name}`}
                            >
                              <Power size={12} />
                              {server.enabled ? "停用" : "启用"}
                            </button>
                            <button
                              type="button"
                              className="danger"
                              onClick={() => removeMcpServer(server)}
                              disabled={toggleMcpMutation.isPending || deleteMcpMutation.isPending}
                              title="从资料库移除"
                              aria-label={`从资料库移除 ${server.name}`}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              {(mcpSearchMutation.data || mcpSearchMutation.isPending) && (
                <div className="composer-mcp-section">
                  <div className="composer-mcp-section-title">
                    <strong>Registry 结果</strong>
                    <span>{mcpSearchMutation.data ? `${mcpSearchMutation.data.candidates.length} 个候选` : "正在搜索"}</span>
                  </div>
                  {mcpSearchMutation.data && mcpSearchMutation.data.candidates.length === 0 ? (
                    <p className="composer-mcp-empty">没有找到匹配的 MCP 服务器，换个关键词试试。</p>
                  ) : (
                    <div className="composer-mcp-grid composer-mcp-results">
                      {mcpSearchMutation.data?.candidates.map((candidate: any) => {
                        const installed = mcpServers.find((server: any) => server.registryServerId === candidate.serverName);
                        const editing = mcpInstallCandidate?.serverName === candidate.serverName;
                        return (
                          <div key={`${candidate.serverName}:${candidate.version}`} className="composer-mcp-candidate">
                            <div className="composer-mcp-candidate-head">
                              <div>
                                <strong>{candidate.title}</strong>
                                <span>{candidate.serverName} · {candidate.version} · {candidate.runtime}</span>
                              </div>
                              <button
                                type="button"
                                className="ghost-button"
                                onClick={() => beginMcpInstall(candidate)}
                                disabled={!candidate.installable || installMcpMutation.isPending || Boolean(installed)}
                              >
                                {installed ? <Check size={13} /> : <Plug size={13} />}
                                {installed ? "已安装" : "安装"}
                              </button>
                            </div>
                            <p>{candidate.description || "Registry 没有提供说明。"}</p>
                            {!candidate.installable && <small className="composer-mcp-unsupported">{candidate.unsupportedReason}</small>}
                            {editing && (
                              <form
                                className="composer-mcp-install-form"
                                onSubmit={(event) => {
                                  event.preventDefault();
                                  submitMcpInstall();
                                }}
                              >
                                <strong>连接所需配置</strong>
                                {candidate.envVariables.filter((variable: any) => variable.defaultValue === null).map((variable: any) => (
                                  <label key={`env:${variable.name}`}>
                                    <span>{variable.name}{variable.required ? " *" : " · 可选"}</span>
                                    <input
                                      type={variable.secret ? "password" : "text"}
                                      value={mcpInstallValues.env[variable.name] ?? ""}
                                      onChange={(event) => setMcpInstallValue("env", variable.name, event.target.value)}
                                      placeholder={variable.placeholder || variable.description || "环境变量值"}
                                      required={variable.required}
                                      autoComplete="off"
                                    />
                                  </label>
                                ))}
                                {candidate.headerVariables.filter((variable: any) => variable.defaultValue === null).map((variable: any) => (
                                  <label key={`header:${variable.name}`}>
                                    <span>{variable.name}{variable.required ? " *" : " · 可选"} · HTTP Header</span>
                                    <input
                                      type={variable.secret ? "password" : "text"}
                                      value={mcpInstallValues.headers[variable.name] ?? ""}
                                      onChange={(event) => setMcpInstallValue("headers", variable.name, event.target.value)}
                                      placeholder={variable.placeholder || variable.description || "Header 值"}
                                      required={variable.required}
                                      autoComplete="off"
                                    />
                                  </label>
                                ))}
                                <div className="composer-mcp-install-actions">
                                  <button type="button" className="ghost-button" onClick={() => setMcpInstallCandidate(null)} disabled={installMcpMutation.isPending}>取消</button>
                                  <button type="submit" className="primary-button" disabled={installMcpMutation.isPending}>
                                    {installMcpMutation.isPending ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
                                    安装并连接
                                  </button>
                                </div>
                              </form>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
          {queuedTask && controlState !== "queued" && (
            <div className="composer-task-queue" aria-live="polite">
              <span className="composer-task-queue-label"><Clock size={12} />排队任务：{queuedTask.title}</span>
              <button type="button" onClick={() => void cancelQueuedTask()} disabled={isCancelling}>
                {isCancelling ? <Loader2 size={12} className="spin" /> : <Square size={10} />}
                取消排队
              </button>
            </div>
          )}
          {queue.length > 0 && (
            <div className="composer-queue" aria-live="polite">
              <span className="composer-queue-label"><Clock size={12} />待发送 · {queue.length}</span>
              {queue.map((item: any, index: any) => (
                <span key={`${index}:${item.text}`} className="composer-queue-chip" title={item.text}>
                  <span>{item.text || `${item.attachments.length} 个附件`}</span>
                  <button
                    type="button"
                    onClick={() => setQueue((prev: any) => prev.filter((_: any, current: any) => current !== index))}
                    aria-label="取消排队"
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {error && (
            <div className="composer-error">
              <span>{error}</span>
              {failedOutgoing && (
                <button type="button" className="ghost-button" onClick={resendLast}>
                  重发上一条
                </button>
              )}
              <button className="icon-button" onClick={() => setError(null)} aria-label="关闭"><X size={14} /></button>
            </div>
          )}
          {attachments.length > 0 && (
            <div className="attachment-row">
              {attachments.map((attachment: any) => (
                <span key={attachment.id} className={`attachment-chip${isImageAttachment(attachment) ? " with-thumb" : ""}`}>
                  <button type="button" className="attachment-open" onClick={() => openPreview(attachmentPreviewTarget(attachment))} title="在侧边栏预览">
                    {isImageAttachment(attachment) ? (
                      <img
                        className="attachment-thumb"
                        src={api.attachmentUrl(attachment.id)}
                        alt={attachment.name}
                        loading="lazy"
                      />
                    ) : (
                      <FileText size={13} />
                    )}
                    <span>{attachment.name}</span>
                    <small>{formatBytes(attachment.bytes)}</small>
                  </button>
                  <button
                    type="button"
                    className="chip-remove"
                    onClick={() => setAttachments((prev: any) => prev.filter((item: any) => item.id !== attachment.id))}
                    aria-label={`移除 ${attachment.name}`}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="composer">
            {(selectedSkill || selectedMcpServers.length > 0) && (
              <div className="composer-context-chips" aria-label="本轮启用的技能与 MCP">
                {selectedSkill && (
                  <span className="composer-skill-chip" title={selectedSkill.descriptionZh ?? selectedSkill.manifest.description ?? "已安装的技能"}>
                    <Sparkles size={13} />
                    <span>技能：{selectedSkill.name}</span>
                    <button type="button" onClick={() => setSelectedSkillId(null)} aria-label="取消使用技能">
                      <X size={11} />
                    </button>
                  </span>
                )}
                {selectedMcpServers.map((server: any) => (
                  <span
                    key={server.id}
                    className="composer-skill-chip composer-mcp-chip"
                    title={mcpServerDescription(server)}
                  >
                    <Plug size={13} />
                    <span>MCP：{server.name}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedMcpServerIds((current: any) => current.filter((id: any) => id !== server.id))}
                      aria-label={`取消使用 ${server.name}`}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {slashOpen && (
              <div className="composer-slash-menu" role="listbox" aria-label="选择命令或技能">
                {slashMatches.length === 0 ? (
                  <p className="composer-slash-empty">没有匹配的命令。输入 / 查看全部命令和技能。</p>
                ) : slashMatches.map((entry: any, index: any) => {
                  const active = index === Math.min(slashIndex, slashMatches.length - 1);
                  if (entry.kind === "command") {
                    return (
                      <button
                        key={`command:${entry.command.id}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`composer-slash-item ${active ? "active" : ""}`}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => chooseComposerCommand(entry.command.id)}
                      >
                        <span className="composer-slash-glyph">/</span>
                        <span>
                          <strong>{entry.command.command}</strong>
                          <small>{entry.command.description}</small>
                        </span>
                      </button>
                    );
                  }
                  if (entry.kind === "mcp") {
                    const selected = selectedMcpServerIds.includes(entry.server.id);
                    const ready = entry.server.enabled && entry.server.status === "ready";
                    return (
                      <button
                        key={`mcp:${entry.server.id}`}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`composer-slash-item ${active ? "active" : ""}`}
                        disabled={!ready}
                        title={mcpServerDescription(entry.server)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => chooseMcpServer(entry.server)}
                      >
                        <Plug size={15} />
                        <span>
                          <strong>{entry.server.name}</strong>
                          <small>{ready ? mcpServerDescription(entry.server) : `MCP 未就绪：${entry.server.error ?? "请先连接"}`}</small>
                        </span>
                        {selected && <Check size={13} />}
                      </button>
                    );
                  }
                  return (
                    <button
                      key={`skill:${entry.skill.id}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`composer-slash-item ${active ? "active" : ""}`}
                      title={entry.skill.descriptionZh ?? entry.skill.manifest.description ?? "已安装的技能"}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => chooseSkill(entry.skill.id)}
                    >
                      <Sparkles size={15} />
                      <span>
                        <strong>{entry.skill.name}</strong>
                        <small>{entry.skill.descriptionZh ?? entry.skill.manifest.description ?? "已安装的技能"}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            <PluginSlot slot="chat.composer.actions" className="composer-plugin-actions" />
            <textarea
              ref={composerRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onComposerKeyDown}
              onPaste={onComposerPaste}
              aria-label="消息"
              placeholder={isWorking ? "继续输入，Enter 按设置排队或引导…" : pausedTask ? "任务已暂停，点击继续后恢复执行…" : "向 Hearth 提问，输入 / 选择命令或技能…"}
              rows={1}
            />
            <button
              type="button"
              className={`composer-send ${isWorking ? "working" : ""}${controlState === "paused" ? " paused" : ""}${controlState === "queued" ? " queue-control" : ""}`}
              onClick={onPrimaryControl}
              disabled={primaryControlDisabled}
              aria-busy={controlState === "sending" || controlState === "running" || controlState === "paused" || controlState === "queued"}
              aria-label={primaryControlTitle}
              title={primaryControlTitle}
            >
              {controlState === "sending"
                ? <Loader2 size={17} className="spin" />
                : controlState === "running"
                  ? isPausing ? <Loader2 size={17} className="spin" /> : <Pause size={17} />
                  : controlState === "paused"
                    ? isResuming ? <Loader2 size={17} className="spin" /> : <Play size={17} />
                    : controlState === "queued"
                      ? isCancelling ? <Loader2 size={17} className="spin" /> : <Square size={15} />
                      : uploading
                        ? <Loader2 size={17} className="spin" />
                        : <ArrowUp size={18} />}
            </button>
          </div>
        </div>
      </section>
      <GoalDialog
        open={goalDialogOpen}
        hasActiveGoal={hasActiveGoal}
        initial={goalSettings}
        onClose={() => setGoalDialogOpen(false)}
        onConfirm={(settings) => {
          setGoalSettings(settings);
          setPlanMode(false);
          if (conversationId) {
            void api.updateConversationSettings(conversationId, { collaborationMode: "build" }).catch(() => undefined);
          }
          setGoalMode(true);
          setGoalDialogOpen(false);
        }}
      />
      <PlanDialog
        view={planDialogOpen ? currentPlan : null}
        executors={executorViews}
        busy={planBusy}
        onClose={() => setPlanDialogOpen(false)}
        onAction={(action, options) => void runPlanAction(action, options)}
      />
      <GoalManageDialog
        mode={goalManageMode}
        view={currentGoal}
        executors={executorViews}
        busy={goalBusy}
        onClose={() => setGoalManageMode(null)}
        onSwitchExecutor={(execution, note) => void runGoalAction("switch_executor", { execution, note })
          .then(() => setGoalManageMode(null))}
        onAmendContract={(contract, note) => void runGoalAction("amend_contract", { contract, note })
          .then(() => setGoalManageMode(null))}
      />
      {panelOpen && (
        <>
          <div
            className="workspace-resizer"
            style={{ right: workspaceWidth }}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整对话栏与预览栏宽度"
            aria-valuemin={MIN_WORKSPACE_WIDTH}
            aria-valuemax={MAX_WORKSPACE_WIDTH}
            aria-valuenow={workspaceWidth}
            tabIndex={0}
            title="拖拽调整对话栏与预览栏宽度"
            onPointerDown={beginWorkspaceResize}
            onPointerMove={moveWorkspaceResize}
            onPointerUp={endWorkspaceResize}
            onPointerCancel={endWorkspaceResize}
            onDoubleClick={() => setWorkspaceWidth(clampWorkspaceWidth(DEFAULT_WORKSPACE_WIDTH))}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                nudgeWorkspaceResize(24);
              } else if (event.key === "ArrowRight") {
                event.preventDefault();
                nudgeWorkspaceResize(-24);
              }
            }}
          />
          <Suspense fallback={null}>
            <ChatWorkspacePanel
              open
              messages={messages}
              tasks={conversationTasks}
              preview={workspacePreview}
              tabs={workspaceTabs}
              activeKey={activePreviewKey}
              onSelectTab={setActivePreviewKey}
              onCloseTab={closePreview}
              onShowList={() => setActivePreviewKey(null)}
              onOpenPreview={openPreview}
              onOpen={openWorkspace}
              onClose={closeWorkspace}
            />
          </Suspense>
        </>
      )}
    </div>
  );
}
