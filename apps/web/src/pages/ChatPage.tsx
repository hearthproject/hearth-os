import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { GoalBar } from "../components/GoalBar.tsx";
import { GoalDialog } from "../components/GoalDialog.tsx";
import { GoalManageDialog, type GoalManageMode } from "../components/GoalManageDialog.tsx";
import { PlanBar } from "../components/PlanBar.tsx";
import { PlanDialog } from "../components/PlanDialog.tsx";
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
import { ApiError, api, chatStream, type GoalSettingsInput } from "../lib/api.ts";
import { attachmentPreviewTarget, artifactPreviewTarget, type PreviewTarget } from "../lib/workspace-preview.ts";
import type { RunInfo } from "../components/InlineRun.tsx";
const InlineRun = lazy(() => import("../components/InlineRun.tsx").then((module) => ({ default: module.InlineRun })));
const ChatWorkspacePanel = lazy(() => import("../components/ChatWorkspacePanel.tsx").then((module) => ({ default: module.ChatWorkspacePanel })));
const Markdown = lazy(() => import("../components/Markdown.tsx").then((module) => ({ default: module.Markdown })));
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from "@hearth/core/constants";
import type {
  ContextUsageSnapshot,
  GoalAction,
  GoalContractPatch,
  GoalExecutionProfile,
  McpRegistryCandidate,
  McpServerView
} from "@hearth/core";
import { formatBytes, formatDuration, formatTime } from "../lib/format.ts";
import { getChatSelection, requestChat, setChatBusy, syncChatSelection, useChatSelection } from "../lib/chat-selection.ts";
import { copyToClipboard } from "../lib/clipboard.ts";
import { executorLabel } from "../lib/labels.ts";
import { confirmDangerPermission } from "../lib/permission-confirmation.ts";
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
} from "../lib/types.ts";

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

import { ChatPageView } from "./chat/ChatPageView.tsx";
import { useChatPageData } from "./chat/useChatPageData.ts";
import { MessageAttachmentChip, PENDING_SETTINGS, clipboardFile, estimateAttachmentTokens, estimateTokensFast, formatTokens, isTaskNoise } from "./chat/ChatPageParts.tsx";

export function ChatPage() {
  const { queryClient, location, selection, mcpParamApplied, abortRef, bottomRef, composerRef, conversationIdRef, handledSelectionNonce, panelConversationRef, queuedDispatchRef, dragDepthRef, workspaceResizeRef, workspaceWidthRef, draftsRef, messagesOwnerRef, workspacePreview, conversationsQuery, tasksQuery, conversationQuery, goalsQuery, goalViews, currentGoal, hasActiveGoal, plansQuery, planViews, currentPlan, hasActivePlan, activeMode, activeModeOption, skillsQuery, mcpServersQuery, executorsQuery, modelRegistryQuery, executorSettingsQuery, conversationDefaultsQuery, conversations, skills, mcpServers, selectedSkill, selectedMcpServers, isGoalCommand, isPlanCommand, isFullCommand, isMcpCommand, isSkillCommand, commandHasArgument, slashTerm, slashCommandMatches, slashSkillMatches, slashMcpMatches, slashMatches, slashOpen, installSkillMutation, mcpSearchMutation, installMcpMutation, probeMcpMutation, toggleMcpMutation, deleteMcpMutation, tasks, conversationTasks, latestNativeTaskId, current, projectsQuery, projects, projectsById, activeProject, serverDefaults, rawSettings, conversationSettings, settingsReady, visibleMessages, runs, runningTask, queuedTask, pausedTask, hasRunningTask, pausedTaskQuery, timeline, conversationId, setConversationId, messages, setMessages, liveRuns, setLiveRuns, input, setInput, attachments, setAttachments, uploading, setUploading, sending, setSending, streaming, setStreaming, streamingStatus, setStreamingStatus, reasoning, setReasoning, goalMode, setGoalMode, goalDialogOpen, setGoalDialogOpen, goalSettings, setGoalSettings, goalBusy, setGoalBusy, goalManageMode, setGoalManageMode, planMode, setPlanMode, planDialogOpen, setPlanDialogOpen, planBusy, setPlanBusy, queue, setQueue, failedOutgoing, setFailedOutgoing, chatExecutions, setChatExecutions, error, setError, draftSettings, setDraftSettings, pendingProjectId, setPendingProjectId, panelOpen, setPanelOpen, workspaceWidth, setWorkspaceWidth, workspaceTabs, setWorkspaceTabs, activePreviewKey, setActivePreviewKey, draggingFiles, setDraggingFiles, selectedSkillId, setSelectedSkillId, selectedMcpServerIds, setSelectedMcpServerIds, mcpPanelOpen, setMcpPanelOpen, skillPanelOpen, setSkillPanelOpen, skillQuery, setSkillQuery, skillSourceInput, setSkillSourceInput, skillRegistry, setSkillRegistry, skillRegistryQuery, setSkillRegistryQuery, skillRegistryBusy, setSkillRegistryBusy, mcpQuery, setMcpQuery, mcpNotice, setMcpNotice, mcpInstallCandidate, setMcpInstallCandidate, mcpInstallValues, setMcpInstallValues, slashIndex, setSlashIndex, modelMenuOpen, setModelMenuOpen, savingEffort, setSavingEffort, reasoningDraft, setReasoningDraft, isCancelling, setIsCancelling, isPausing, setIsPausing, isResuming, setIsResuming, switchingModel, setSwitchingModel, followUpNotice, setFollowUpNotice, resumeReferences, setResumeReferences, isLeavingProject, setIsLeavingProject, contextUsage, setContextUsage, skillInstallRequest, setSkillInstallRequest, skillNotice, setSkillNotice, searchSkillRegistry } = useChatPageData({ resetConversationView, recoverMissingConversation, dispatch });

  function resetConversationView(id: string | null) {
    const previousId = conversationIdRef.current;
    if (previousId !== id) {
      // 输入框、附件和本轮技能/MCP 都属于具体会话，切走时存档、切回时还原。
      if (previousId) {
        draftsRef.current.set(previousId, {
          input,
          attachments,
          skillId: selectedSkillId,
          mcpServerIds: selectedMcpServerIds
        });
      }
      const draft = id ? draftsRef.current.get(id) ?? null : null;
      setInput(draft?.input ?? "");
      setAttachments(draft?.attachments ?? []);
      setSelectedSkillId(draft?.skillId ?? null);
      setSelectedMcpServerIds(draft?.mcpServerIds ?? []);
      // 待发送队列绑定的是旧会话，留着会把消息发错地方。
      setQueue([]);
    }
    setConversationId(id);
    conversationIdRef.current = id;
    setMessages([]);
    messagesOwnerRef.current = null;
    setLiveRuns([]);
    setStreaming("");
    setStreamingStatus("");
    setReasoning("");
    setDraftSettings(null);
    setContextUsage(null);
    setWorkspaceTabs([]);
    setActivePreviewKey(null);
    setDraggingFiles(false);
    dragDepthRef.current = 0;
    setModelMenuOpen(false);
    // 模式属于会话：切走后必须清掉当前会话的目标/计划选择，避免串到平行会话。
    setGoalMode(false);
    setPlanMode(false);
    setGoalDialogOpen(false);
    setPlanDialogOpen(false);
    setGoalManageMode(null);
    setMcpPanelOpen(false);
    setSkillPanelOpen(false);
    setMcpNotice(null);
    setSkillNotice(null);
    if (id) localStorage.setItem("hearth.conversation", id);
    else localStorage.removeItem("hearth.conversation");
  }

  function recoverMissingConversation() {
    const staleId = conversationIdRef.current;
    if (staleId) {
      void queryClient.cancelQueries({ queryKey: ["conversation", staleId], exact: true });
      queryClient.removeQueries({ queryKey: ["conversation", staleId], exact: true });
    }
    resetConversationView(null);
    setPendingProjectId(null);
    syncChatSelection(null, null);
    setError("原对话已失效，已为你开始新对话。");
  }

  function openWorkspace() {
    setPanelOpen(true);
  }

  function beginWorkspaceResize(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    workspaceResizeRef.current = { startX: event.clientX, startWidth: workspaceWidthRef.current };
  }

  function moveWorkspaceResize(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = workspaceResizeRef.current;
    if (!drag) return;
    const next = clampWorkspaceWidth(drag.startWidth + drag.startX - event.clientX);
    setWorkspaceWidth(next);
  }

  function endWorkspaceResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (!workspaceResizeRef.current) return;
    workspaceResizeRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // The pointer may already be gone.
    }
  }

  function nudgeWorkspaceResize(delta: number) {
    setWorkspaceWidth((width) => clampWorkspaceWidth(width + delta));
  }

  function closeWorkspace() {
    setPanelOpen(false);
  }

  const openPreview = useCallback((preview: PreviewTarget) => {
    const key = previewKeyOf(preview);
    setWorkspaceTabs((current) => {
      if (current.some((tab) => previewKeyOf(tab) === key)) return current;
      // 预览像编辑器一样多开，最多保留 8 个标签，超出时淘汰最早的。
      return [...current, preview].slice(-8);
    });
    setActivePreviewKey(key);
    setPanelOpen(true);
  }, []);

  const closePreview = useCallback((key: string) => {
    setWorkspaceTabs((current) => current.filter((tab) => previewKeyOf(tab) !== key));
  }, []);

  function patchSettings(patch: ConversationSettingsPatch) {
    const next: ConversationSettings = {
      executorEnabled: {
        native: patch.executorEnabled?.native ?? conversationSettings.executorEnabled.native ?? false,
        codex: patch.executorEnabled?.codex ?? conversationSettings.executorEnabled.codex ?? false,
        "deepseek-harness": patch.executorEnabled?.["deepseek-harness"] ?? conversationSettings.executorEnabled["deepseek-harness"] ?? false
      },
      approvalMode: patch.approvalMode ?? conversationSettings.approvalMode ?? "workspace",
      executionMode: patch.executionMode ?? conversationSettings.executionMode ?? "standard",
      collaborationMode: patch.collaborationMode ?? conversationSettings.collaborationMode ?? "build",
      agentMode: patch.agentMode ?? conversationSettings.agentMode ?? "single",
      capabilityMode: patch.capabilityMode ?? conversationSettings.capabilityMode ?? "standard",
      permissionProfile: patch.permissionProfile ?? conversationSettings.permissionProfile ?? "workspace",
      preferredExecutorId: patch.preferredExecutorId !== undefined
        ? patch.preferredExecutorId
        : conversationSettings.preferredExecutorId
    };
    if (!conversationId) {
      setDraftSettings(next);
      return;
    }
    const id = conversationId;
    queryClient.setQueryData<ConversationDetail>(["conversation", id], (old) =>
      old ? { ...old, conversation: { ...old.conversation, settings: next } } : old
    );
    queryClient.setQueryData<{ conversations: ConversationListItem[] }>(["conversations"], (old) =>
      old ? {
        conversations: old.conversations.map((item) => item.id === id ? { ...item, settings: next } : item)
      } : old
    );
    void api.updateConversationSettings(id, patch)
      .then(async () => {
        await queryClient.invalidateQueries({ queryKey: ["conversations"] });
        await queryClient.invalidateQueries({ queryKey: ["conversation", id] });
      })
      .catch((caught) => {
        setError(caught instanceof Error ? caught.message : "保存对话设置失败");
        void queryClient.invalidateQueries({ queryKey: ["conversations"] });
        void queryClient.invalidateQueries({ queryKey: ["conversation", id] });
      });
  }

  function toggleAgentMode() {
    const next = conversationSettings.agentMode === "team" ? "single" : "team";
    patchSettings({ agentMode: next });
  }
  function choosePermissionProfile(profile: PermissionProfile) {
    if (profile === "danger" && !confirmDangerPermission()) return;
    patchSettings({ permissionProfile: profile });
  }

  function chooseExecutor(executorId: ExecutorId | "") {
    if (!executorId) return;
    // Persist globally: the next conversation must keep the same executor.
    void api.saveExecutorSettings({ preferredExecutorId: executorId })
      .then(() => {
        queryClient.setQueryData<{ settings: ConversationSettings }>(["conversationDefaults"], (old) =>
          old ? { ...old, settings: { ...old.settings, preferredExecutorId: executorId } } : old
        );
        return Promise.all([
          queryClient.invalidateQueries({ queryKey: ["conversationDefaults"] }),
          queryClient.invalidateQueries({ queryKey: ["executorSettings"] }),
          queryClient.invalidateQueries({ queryKey: ["executors"] })
        ]);
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : "保存执行器失败"));
    patchSettings({
      preferredExecutorId: executorId,
      executorEnabled: { ...conversationSettings.executorEnabled, [executorId]: true }
    });
  }

  function changeReasoningEffort(effort: ReasoningEffort) {
    setReasoningDraft(effort);
    setSavingEffort(true);
    void api.saveExecutorSettings({ reasoningEffort: effort })
      .then(() => Promise.all([
        queryClient.invalidateQueries({ queryKey: ["health"] }),
        queryClient.invalidateQueries({ queryKey: ["executorSettings"] })
      ]))
      .catch((caught) => {
        setReasoningDraft(null);
        setError(caught instanceof Error ? caught.message : "保存推理强度失败");
      })
      .finally(() => setSavingEffort(false));
  }

  async function changeModel(profileId: string) {
    if (!selectedExecutorId || switchingModel) return;
    if (selectedExecutor?.modelBinding?.profileId === profileId) return;
    setSwitchingModel(true);
    setError(null);
    try {
      await api.saveExecutorModelBinding(selectedExecutorId, {
        profileId,
        protocolOverride: null,
        modelOverride: null
      });
      setReasoningDraft(null);
      setContextUsage(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["executors"] }),
        queryClient.invalidateQueries({ queryKey: ["health"] }),
        queryClient.invalidateQueries({ queryKey: ["modelRegistry"] }),
        queryClient.invalidateQueries({ queryKey: ["conversationDefaults"] }),
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
        queryClient.invalidateQueries({ queryKey: ["executorSettings"] }),
        ...(conversationId ? [queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] })] : [])
      ]);
      setModelMenuOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? `切换模型失败：${caught.message}` : "切换模型失败，请重试");
    } finally {
      setSwitchingModel(false);
    }
  }

  async function uploadFiles(files: File[]) {
    if (files.length === 0) return;
    if (uploading) {
      setError("附件正在上传，请稍候再添加");
      return;
    }
    setError(null);
    if (attachments.length + files.length > 5) {
      setError(`每条消息最多 5 个附件，还可以添加 ${Math.max(0, 5 - attachments.length)} 个`);
      return;
    }
    const oversized = files.find((file) => file.size > 25 * 1024 * 1024);
    if (oversized) {
      setError(`“${oversized.name}”超过 25 MB`);
      return;
    }
    setUploading(true);
    try {
      const uploaded = await api.uploadAttachments(files);
      setAttachments((prev) => [...prev, ...uploaded].slice(0, 5));
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : "上传失败");
    } finally {
      setUploading(false);
    }
  }

  function onComposerPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file))
      .map((file, index) => clipboardFile(file, index));
    if (files.length === 0) return;
    event.preventDefault();
    void uploadFiles(files);
  }

  function hasFiles(event: DragEvent<HTMLElement>): boolean {
    return Array.from(event.dataTransfer.types).includes("Files");
  }

  function onComposerDragEnter(event: DragEvent<HTMLElement>) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDraggingFiles(true);
  }

  function onComposerDragOver(event: DragEvent<HTMLElement>) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!draggingFiles) setDraggingFiles(true);
  }

  function onComposerDragLeave(event: DragEvent<HTMLElement>) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingFiles(false);
  }

  function onComposerDrop(event: DragEvent<HTMLElement>) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    void uploadFiles(Array.from(event.dataTransfer.files));
  }

  async function persistBuildMode(): Promise<void> {
    setPlanMode(false);
    setGoalMode(false);
    setGoalDialogOpen(false);
    setPlanDialogOpen(false);
    if (conversationId) {
      await api.updateConversationSettings(conversationId, { collaborationMode: "build" });
    }
  }

  async function exitToBuildMode(note?: string): Promise<boolean> {
    if (planBusy || goalBusy) return false;
    setError(null);
    setPlanBusy(true);
    setGoalBusy(true);
    try {
      if (hasActivePlan && currentPlan) {
        await api.planAction(currentPlan.id, "cancel", {
          expectedRevision: currentPlan.revision,
          ...(note ? { note } : {})
        });
      }
      if (hasActiveGoal && currentGoal) {
        await api.goalAction(currentGoal.goal.goalId, "stop", {
          ...(currentGoal.goal.revision !== undefined ? { expectedRevision: currentGoal.goal.revision } : {}),
          ...(note ? { note } : {})
        });
      }
      await persistBuildMode();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["plans", conversationId] }),
        queryClient.invalidateQueries({ queryKey: ["goals", conversationId] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] })
      ]);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? `退出当前模式失败：${caught.message}` : "退出当前模式失败，请重试");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["plans", conversationId] }),
        queryClient.invalidateQueries({ queryKey: ["goals", conversationId] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] })
      ]);
      return false;
    } finally {
      setPlanBusy(false);
      setGoalBusy(false);
    }
  }

  async function runGoalAction(action: GoalAction, options: {
    expectedRevision?: number;
    note?: string;
    execution?: GoalExecutionProfile;
    contract?: GoalContractPatch;
  } = {}): Promise<void> {
    const view = currentGoal;
    if (!view || goalBusy) return;
    setGoalBusy(true);
    setError(null);
    try {
      await api.goalAction(view.goal.goalId, action, {
        ...options,
        ...((options.expectedRevision ?? view.goal.revision) !== undefined
          ? { expectedRevision: options.expectedRevision ?? view.goal.revision }
          : {})
      });
      if (action === "stop") await persistBuildMode();
      await queryClient.invalidateQueries({ queryKey: ["goals", conversationId] });
      await queryClient.invalidateQueries({ queryKey: ["plans", conversationId] });
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
    } catch (caught) {
      setError(caught instanceof Error ? `目标操作失败：${caught.message}` : "目标操作失败，请重试");
    } finally {
      setGoalBusy(false);
    }
  }

  async function handleGoalCommand(text: string): Promise<void> {
    const match = text.match(/^\/goal(?:\s+([\s\S]*))?$/i);
    const argument = match?.[1]?.trim() ?? "";
    if (!argument || /^status$/i.test(argument)) {
      await goalsQuery.refetch();
      if (!hasActiveGoal) setError("当前会话还没有目标。发送 /goal <目标> 创建。");
      return;
    }
    const action = argument.toLowerCase();
    if (["pause", "resume", "stop", "replan", "complete", "approve"].includes(action)) {
      if (!currentGoal) {
        setError("当前会话没有可操作的目标。");
        return;
      }
      await runGoalAction(action as "pause" | "resume" | "stop" | "replan" | "complete" | "approve");
      return;
    }
    if (hasActiveGoal || goalMode) {
      if (!(await exitToBuildMode("切换到新的目标"))) return;
    }
    setPlanMode(false);
    const outgoing: OutgoingMessage = {
      text: argument,
      attachments: [],
      skillId: null,
      mcpServerIds: selectedMcpServerIds,
      goalMode: true,
      goalSettings
    };
    await dispatch(outgoing);
  }

  async function runPlanAction(action: PlanActionName, options: { note?: string; planMarkdown?: string; executorId?: ExecutorId } = {}): Promise<void> {
    const view = currentPlan;
    if (!view || planBusy) return;
    setPlanBusy(true);
    setError(null);
    try {
      await api.planAction(view.id, action, {
        expectedRevision: view.revision,
        ...(options.note ? { note: options.note } : {}),
        ...(options.planMarkdown !== undefined ? { planMarkdown: options.planMarkdown } : {}),
        ...(options.executorId ? { executorId: options.executorId } : {})
      });
      if (action === "approve" || action === "cancel") await persistBuildMode();
      await queryClient.invalidateQueries({ queryKey: ["plans", conversationId] });
      await queryClient.invalidateQueries({ queryKey: ["goals", conversationId] });
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
    } catch (caught) {
      setError(caught instanceof Error ? `计划操作失败：${caught.message}` : "计划操作失败，请重试");
    } finally {
      setPlanBusy(false);
    }
  }

  async function handlePlanCommand(text: string): Promise<void> {
    const match = text.match(/^\/plan(?:\s+([\s\S]*))?$/i);
    const argument = match?.[1]?.trim() ?? "";
    if (!argument || /^status$/i.test(argument)) {
      await plansQuery.refetch();
      if (!hasActivePlan) setError("当前会话还没有计划。发送 /plan <目标> 开始。");
      else setPlanDialogOpen(true);
      return;
    }
    const action = argument.toLowerCase();
    if (["approve", "cancel", "replan", "retry"].includes(action)) {
      if (!currentPlan) {
        setError("当前会话没有可操作的计划。");
        return;
      }
      await runPlanAction(action as PlanActionName);
      return;
    }
    if (hasActiveGoal || goalMode) {
      if (!(await exitToBuildMode("切换到计划模式"))) return;
    }
    setGoalMode(false);
    setPlanMode(true);
    await dispatch({ text: argument, attachments: [], skillId: null, mcpServerIds: selectedMcpServerIds, planMode: true });
  }

  function handleMcpCommand(text: string): void {
    const match = text.match(/^\/mcp(?:\s+([\s\S]*))?$/i);
    const query = match?.[1]?.trim() ?? "";
    setMcpPanelOpen(true);
    setMcpInstallCandidate(null);
    setMcpNotice(null);
    if (query) {
      setMcpQuery(query);
      mcpSearchMutation.mutate(query);
    }
  }

  async function togglePlanMode(): Promise<void> {
    if (hasActivePlan || hasActiveGoal) {
      await exitToBuildMode();
      return;
    }
    if (goalMode) {
      setGoalMode(false);
      setPlanMode(true);
      if (conversationId) {
        await api.updateConversationSettings(conversationId, { collaborationMode: "plan" }).catch((caught) => {
          setError(caught instanceof Error ? caught.message : "保存计划模式失败");
        });
      }
      return;
    }
    const next = !planMode;
    setPlanMode(next);
    if (conversationId) {
      await api.updateConversationSettings(conversationId, { collaborationMode: next ? "plan" : "build" }).catch((caught) => {
        setError(caught instanceof Error ? caught.message : "保存模式失败");
      });
    }
  }

  async function send(oppositeFollowUp = false) {
    const text = input.trim();
    if (uploading || !settingsReady || (!text && attachments.length === 0)) return;
    if (text.length > 500) return;
    if (selectedExecutorUnavailable) {
      setError(`${selectedExecutorName} 当前不可用，不会自动切换执行器。${selectedExecutor?.health.issues.join("；") ?? "请到设置中测试可用性。"}`);
      return;
    }
    if (pausedTask && !runningTask && !queuedTask) {
      setError("当前任务已暂停。请先点击继续，或查看任务证据后重新执行。");
      return;
    }
    if (text && isGoalCommand && attachments.length === 0) {
      setInput("");
      setGoalDialogOpen(false);
      await handleGoalCommand(text);
      return;
    }
    if (text && isPlanCommand && attachments.length === 0) {
      setInput("");
      setPlanDialogOpen(false);
      await handlePlanCommand(text);
      return;
    }
    if (text && isMcpCommand && attachments.length === 0) {
      setInput("");
      handleMcpCommand(text);
      return;
    }
    if (text && isSkillCommand && attachments.length === 0) {
      setInput("");
      handleSkillCommand(text);
      return;
    }
    if (text && isFullCommand && attachments.length === 0) {
      setInput("");
      await resetToFullMode();
      return;
    }

    const outgoing: OutgoingMessage = {
      text,
      attachments,
      skillId: selectedSkillId,
      mcpServerIds: selectedMcpServerIds,
      ...(goalMode ? { goalMode: true, goalSettings } : {}),
      ...(planMode ? { planMode: true } : {})
    };
    const canUseTaskFollowUp = Boolean(
      runningTask
      && text
      && attachments.length === 0
      && !selectedSkillId
      && selectedMcpServerIds.length === 0
    );
    const clearComposer = () => {
      setInput("");
      setAttachments([]);
      if (selectedSkillId) setSelectedSkillId(null);
      if (selectedMcpServerIds.length > 0) setSelectedMcpServerIds([]);
      if (goalMode) setGoalMode(false);
    };

    if (canUseTaskFollowUp && runningTask) {
      const defaultMode = executorSettingsQuery.data?.settings.followUpMode ?? "queue";
      const mode: TaskFollowUpMode = oppositeFollowUp
        ? defaultMode === "queue" ? "steer" : "queue"
        : defaultMode;
      setError(null);
      setFollowUpNotice(null);
      try {
        await api.addFollowUp(runningTask.id, text, mode);
        clearComposer();
        setFollowUpNotice(mode === "queue"
          ? "已排队。当前轮结束后会立即处理这条消息。"
          : "已提交引导。执行器会在安全中断当前回合后应用这条指令。");
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["task", runningTask.id] }),
          queryClient.invalidateQueries({ queryKey: ["tasks"] }),
          queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] })
        ]);
      } catch (caught) {
        setError(caught instanceof Error ? `${mode === "queue" ? "排队" : "引导"}失败：${caught.message}` : "追加消息失败，请重试");
      }
      return;
    }

    clearComposer();
    setError(null);
    setFollowUpNotice(null);
    if (sending || hasRunningTask) {
      setQueue((prev) => [...prev, outgoing]);
      return;
    }
    await dispatch(outgoing);
  }

  function resendLast(): void {
    if (!failedOutgoing) return;
    setError(null);
    if (sending || hasRunningTask) {
      setQueue((prev) => [...prev, failedOutgoing]);
      return;
    }
    void dispatch(failedOutgoing);
  }

  async function cancelQueuedTask() {
    if (!queuedTask || isCancelling) return;
    setIsCancelling(true);
    setError(null);
    try {
      await api.cancel(queuedTask.id);
      setLiveRuns((prev) => prev.map((run) => run.id === queuedTask.id ? { ...run, status: "cancelled" } : run));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] })
      ]);
    } catch (caught) {
      setError(caught instanceof Error ? `取消排队失败：${caught.message}` : "取消排队失败，请重试");
    } finally {
      setIsCancelling(false);
    }
  }

  async function pauseRunningTask() {
    if (!runningTask || isPausing || isCancelling) return;
    setIsPausing(true);
    setError(null);
    try {
      const result = await api.pause(runningTask.id);
      const resume = result.resume;
      if (resume) {
        setResumeReferences((current) => ({ ...current, [runningTask.id]: resume }));
      } else {
        setResumeReferences((current) => {
          const next = { ...current };
          delete next[runningTask.id];
          return next;
        });
      }
      setLiveRuns((prev) => prev.map((run) => run.id === runningTask.id
        ? { ...run, status: result.task.status }
        : run));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["task", runningTask.id] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] })
      ]);
    } catch (caught) {
      setError(caught instanceof Error ? `暂停失败：${caught.message}` : "暂停失败，请重试");
    } finally {
      setIsPausing(false);
    }
  }

  async function resumePausedTask() {
    if (!pausedTask || isResuming) return;
    const reference = resumeReferences[pausedTask.id] ?? pausedTaskQuery.data?.resume ?? null;
    if (!reference) {
      setError("这个任务没有可用的恢复检查点，无法继续。请查看任务证据后重新执行。");
      return;
    }
    setIsResuming(true);
    setError(null);
    try {
      const resumed = await api.resume(pausedTask.id, reference);
      setLiveRuns((prev) => prev.map((run) => run.id === pausedTask.id
        ? { ...run, status: resumed.status }
        : run));
      setResumeReferences((current) => {
        const next = { ...current };
        delete next[pausedTask.id];
        return next;
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["task", pausedTask.id] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] })
      ]);
    } catch (caught) {
      setError(caught instanceof Error ? `继续失败：${caught.message}` : "继续失败，请重试");
    } finally {
      setIsResuming(false);
    }
  }

  async function leaveProjectConversation() {
    if (!(current?.projectId || pendingProjectId) || selection.busy || isLeavingProject) return;
    setIsLeavingProject(true);
    setError(null);
    try {
      // Keep the current project conversation and its history; switch to a
      // fresh standalone conversation instead of unbinding or deleting it.
      const conversation = await api.createConversation();
      await queryClient.invalidateQueries({ queryKey: ["conversations"] });
      requestChat(conversation.id);
    } catch (caught) {
      setError(caught instanceof Error ? `退出项目失败：${caught.message}` : "退出项目失败，请重试");
    } finally {
      setIsLeavingProject(false);
    }
  }

  async function dispatch(outgoing: OutgoingMessage) {
    setFailedOutgoing(null);
    const {
      text,
      attachments: sentAttachments,
      skillId: sentSkillId,
      mcpServerIds: sentMcpServerIds,
      goalMode: sentGoalMode,
      goalSettings: sentGoalSettings,
      planMode: sentPlanMode
    } = outgoing;
    const startedAt = Date.now();
    setStreaming("");
    setReasoning("");
    setStreamingStatus("正在执行中…");
    setSending(true);
    const historyTokens = estimateTokensFast(visibleMessages.map((message) => message.content).join("\n"));
    const userTokens = estimateTokensFast(text);
    const attachmentTokens = estimateAttachmentTokens(sentAttachments);
    const priorMeasured = contextUsage?.source === "measured" ? contextUsage.inputTokens : 0;
    setContextUsage({
      inputTokens: Math.max(historyTokens + userTokens + attachmentTokens, priorMeasured + userTokens),
      outputTokens: 0,
      source: "estimated",
      scope: "task",
      measuredAt: new Date().toISOString(),
      ...(contextUsage?.contextWindowTokens ? { contextWindowTokens: contextUsage.contextWindowTokens } : {}),
      ...(contextUsage?.model ? { model: contextUsage.model } : {}),
      breakdown: {
        ...(historyTokens ? { history: historyTokens } : {}),
        ...(userTokens ? { user: userTokens } : {}),
        ...(attachmentTokens ? { attachments: attachmentTokens } : {})
      }
    });
    const controller = new AbortController();
    abortRef.current = controller;
    let answer = "";
    let reasoningText = "";
    // Streaming deltas arrive per token. Re-parsing the whole markdown answer
    // on every token is O(n²) and makes long replies stutter, so coalesce UI
    // updates into ~15fps frames while keeping the buffer authoritative.
    let streamTimer: number | null = null;
    const flushStream = () => {
      streamTimer = null;
      setStreaming(answer);
      setReasoning(reasoningText);
    };
    const scheduleStream = () => {
      if (streamTimer !== null) return;
      streamTimer = window.setTimeout(flushStream, 66);
    };
    const stopStreamTimer = () => {
      if (streamTimer === null) return;
      window.clearTimeout(streamTimer);
      streamTimer = null;
    };

    try {
      await chatStream(
        {
          ...(conversationId ? { conversationId } : {}),
          ...(!conversationId && pendingProjectId ? { projectId: pendingProjectId } : {}),
          ...(text ? { message: text } : {}),
          ...(sentSkillId ? { skillId: sentSkillId } : {}),
          ...(sentMcpServerIds.length > 0 ? { mcpServerIds: sentMcpServerIds } : {}),
          ...(sentAttachments.length > 0 ? { attachments: sentAttachments } : {}),
          ...(sentGoalMode ? { goalMode: true, goalSettings: sentGoalSettings ?? {} } : {}),
          ...(sentPlanMode ? { planMode: true } : {}),
          ...(!conversationId ? { settings: conversationSettings } : {})
        },
        {
          signal: controller.signal,
          onEvent: (event, data) => {
            if (event === "conversation") {
              const conversation = data as {
                id: string;
                title: string;
                createdAt: string;
                updatedAt: string;
                settings: ConversationSettings;
                projectId?: string | null;
              };
              setConversationId(conversation.id);
              conversationIdRef.current = conversation.id;
              if (conversation.settings) setDraftSettings(conversation.settings);
              setPendingProjectId(null);
              localStorage.setItem("hearth.conversation", conversation.id);
              queryClient.setQueryData<ConversationDetail>(["conversation", conversation.id], (old) =>
                old ? { ...old, conversation } : old
              );
              queryClient.setQueryData<{ conversations: ConversationListItem[] }>(["conversations"], (old) => {
                if (!old) return old;
                const existing = old.conversations.find((item) => item.id === conversation.id);
                if (!existing) {
                  return {
                    conversations: [
                      { ...conversation, messageCount: 0, preview: "" },
                      ...old.conversations
                    ]
                  };
                }
                return {
                  conversations: old.conversations.map((item) =>
                    item.id === conversation.id ? { ...item, ...conversation } : item
                  )
                };
              });
            } else if (event === "status") {
              const status = data as { message?: string };
              setStreamingStatus(status.message || "正在执行中…");
            } else if (event === "routing") {
              setStreamingStatus("正在进入统一执行器…");
            } else if (event === "user") {
              setMessages((prev) => [...prev, data as ChatMessageRecord]);

            } else if (event === "delta") {
              const firstContent = !answer;
              answer += (data as { text: string }).text;
              if (firstContent) setStreamingStatus("正在生成回答…");
              scheduleStream();
            } else if (event === "reasoning") {
              if (!reasoningText) setStreamingStatus("正在思考…");
              reasoningText += (data as { text: string }).text;
              scheduleStream();
            } else if (event === "usage") {
              const usage = data as Partial<ContextUsage>;
              const nextUsage: ContextUsage = {
                inputTokens: Math.max(0, usage.inputTokens ?? 0),
                outputTokens: Math.max(0, usage.outputTokens ?? 0),
                ...(usage.contextWindowTokens ? { contextWindowTokens: usage.contextWindowTokens } : {}),
                ...(usage.model ? { model: usage.model } : {}),
                ...(usage.reasoningEffort ? { reasoningEffort: usage.reasoningEffort } : {}),
                ...(usage.breakdown ? { breakdown: usage.breakdown } : {}),
                source: usage.source ?? "estimated",
                scope: usage.scope ?? "task",
                measuredAt: usage.measuredAt ?? new Date().toISOString()
              };
              setContextUsage((previous) => preferContextUsage(previous, nextUsage));
            } else if (event === "task") {
              const payload = data as { task: { id: string; title: string; status: RunInfo["status"]; createdAt: string; updatedAt: string; executorId?: string | null } };
              const task = payload.task;
              if (task?.id) {
                setStreamingStatus("任务已派出，正在执行…");
                setLiveRuns((prev) => [
                  ...prev.filter((item) => item.id !== task.id),
                  {
                    id: task.id,
                    title: task.title,
                    status: task.status,
                    createdAt: task.createdAt,
                    updatedAt: task.updatedAt,
                    executorId: task.executorId ?? null
                  }
                ]);
              }
              void queryClient.invalidateQueries({ queryKey: ["tasks"] });
              void queryClient.invalidateQueries({ queryKey: ["plans"] });
              void queryClient.invalidateQueries({ queryKey: ["conversations"] });
            } else if (event === "skill_install") {
              const payload = data as { source: string };
              setSkillInstallRequest({ source: payload.source });
              setSkillNotice(null);
            } else if (event === "done") {
              const message = data as ChatMessageRecord;
              stopStreamTimer();
              setStreaming("");
              setReasoning("");
              setStreamingStatus("已完成");              if (!isTaskNoise(message)) {
                setMessages((prev) => (prev.some((item) => item.id === message.id) ? prev : [...prev, message]));
              }
              if (!message.taskId && reasoningText.trim()) {
                setChatExecutions((prev) => ({
                  ...prev,
                  [message.id]: { reasoning: reasoningText, durationMs: Date.now() - startedAt }
                }));
              }
            } else if (event === "error") {
              setStreamingStatus("执行失败");
              setError((data as { message: string }).message);
              setFailedOutgoing(outgoing);
            }
          }
        }
      );
    } catch (sendError) {
      if (sendError instanceof ApiError && sendError.status === 404) {
        recoverMissingConversation();
        setInput(text);
        if (sentSkillId) setSelectedSkillId(sentSkillId);
        if (sentMcpServerIds.length > 0) setSelectedMcpServerIds(sentMcpServerIds);
        setError("原对话已失效，已为你开始新对话，请重新发送。");
      } else if (!controller.signal.aborted) {
        setError(sendError instanceof Error ? sendError.message : "发送失败");
        setFailedOutgoing(outgoing);
      }
    } finally {
      stopStreamTimer();
      abortRef.current = null;
      setSending(false);
      setStreaming("");
      setStreamingStatus("");
      setReasoning("");
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["plans"] });
      const activeId = conversationIdRef.current;
      if (activeId) void queryClient.invalidateQueries({ queryKey: ["conversation", activeId] });
    }
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Tab" && event.shiftKey) {
      event.preventDefault();
      void togglePlanMode();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (slashOpen && slashMatches.length > 0) {
        event.preventDefault();
        const match = slashMatches[Math.min(slashIndex, slashMatches.length - 1)];
        if (match?.kind === "command") chooseComposerCommand(match.command.id);
        else if (match?.kind === "skill") chooseSkill(match.skill.id);
        else if (match?.kind === "mcp") chooseMcpServer(match.server);
        return;
      }
      event.preventDefault();
      void send(event.ctrlKey || event.metaKey);
      return;
    }
    if (slashOpen && (event.key === "ArrowDown" || event.key === "ArrowUp") && slashMatches.length > 0) {
      event.preventDefault();
      const offset = event.key === "ArrowDown" ? 1 : -1;
      setSlashIndex((current) => (current + offset + slashMatches.length) % slashMatches.length);
      return;
    }
    if (slashOpen && event.key === "Escape") {
      event.preventDefault();
      setInput("");
    }
  }

  function chooseSkill(id: string) {
    setSelectedSkillId(id);
    setInput("");
    setSkillPanelOpen(false);
    setSlashIndex(0);
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function chooseMcpServer(server: McpServerView) {
    setInput("");
    setSlashIndex(0);
    toggleMcpServer(server);
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function toggleMcpServer(server: McpServerView): void {
    if (!server.enabled || server.status !== "ready") {
      setMcpNotice(server.error ?? "这个 MCP 服务器尚未连接成功，请先重试连接。");
      return;
    }
    setSelectedMcpServerIds((current) => {
      if (current.includes(server.id)) return current.filter((id) => id !== server.id);
      if (current.length >= MAX_SELECTED_MCP_SERVERS) {
        setMcpNotice(`一次任务最多选择 ${MAX_SELECTED_MCP_SERVERS} 个 MCP 服务器。`);
        return current;
      }
      return [...current, server.id];
    });
  }

  function runMcpSearch(): void {
    const query = mcpQuery.trim();
    if (!query) {
      setMcpNotice("输入用途或名称搜索 MCP Registry。");
      return;
    }
    setMcpNotice(null);
    setMcpInstallCandidate(null);
    mcpSearchMutation.mutate(query);
  }

  function beginMcpInstall(candidate: McpRegistryCandidate): void {
    if (!candidate.installable) {
      setMcpNotice(candidate.unsupportedReason ?? "这个 MCP 服务器暂时不能安装。");
      return;
    }
    const needsConfiguration = [...candidate.envVariables, ...candidate.headerVariables]
      .some((variable) => variable.defaultValue === null);
    if (!needsConfiguration) {
      installMcpMutation.mutate({ candidate, env: {}, headers: {} });
      return;
    }
    const env = Object.fromEntries(candidate.envVariables
      .filter((variable) => variable.defaultValue === null)
      .map((variable) => [variable.name, ""]));
    const headers = Object.fromEntries(candidate.headerVariables
      .filter((variable) => variable.defaultValue === null)
      .map((variable) => [variable.name, ""]));
    setMcpNotice(null);
    setMcpInstallCandidate(candidate);
    setMcpInstallValues({ env, headers });
  }

  function setMcpInstallValue(kind: "env" | "headers", name: string, value: string): void {
    setMcpInstallValues((current) => ({ ...current, [kind]: { ...current[kind], [name]: value } }));
  }

  function submitMcpInstall(): void {
    if (!mcpInstallCandidate) return;
    installMcpMutation.mutate({ candidate: mcpInstallCandidate, ...mcpInstallValues });
  }

  function removeMcpServer(server: McpServerView): void {
    if (!window.confirm(`从资料库移除 MCP 服务器“${server.name}”？`)) return;
    deleteMcpMutation.mutate(server.id);
  }

  async function chooseComposerCommand(id: ComposerCommandId) {
    setInput("");
    setSlashIndex(0);
    if (id === "mcp") {
      setMcpPanelOpen(true);
      setSkillPanelOpen(false);
      setMcpNotice(null);
      void mcpServersQuery.refetch();
      requestAnimationFrame(() => composerRef.current?.focus());
      return;
    }
    if (id === "skill") {
      setSkillPanelOpen(true);
      setMcpPanelOpen(false);
      setSkillNotice(null);
      void skillsQuery.refetch();
      requestAnimationFrame(() => composerRef.current?.setSelectionRange?.(0, 0));
      return;
    }
    if (hasActivePlan || hasActiveGoal || goalMode || planMode) {
      if (!(await exitToBuildMode("切换到新的执行模式"))) {
        requestAnimationFrame(() => composerRef.current?.focus());
        return;
      }
    }
    if (id === "plan") {
      if (goalMode) setGoalMode(false);
      setGoalDialogOpen(false);
      setPlanMode(true);
      if (conversationId) {
        void api.updateConversationSettings(conversationId, { collaborationMode: "plan" }).catch(() => undefined);
      }
    } else {
      setGoalDialogOpen(true);
    }
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function handleSkillCommand(text: string): void {
    const match = text.match(/^\/skill(?:\s+([\s\S]*))?$/i);
    const query = match?.[1]?.trim() ?? "";
    setSkillPanelOpen(true);
    setMcpPanelOpen(false);
    setSkillNotice(null);
    if (query) {
      setSkillQuery(query);
      void searchSkillRegistry(query);
    }
    void skillsQuery.refetch();
  }

  async function resetToFullMode(): Promise<void> {
    setInput("");
    setSlashIndex(0);
    await exitToBuildMode("退出当前执行模式");
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  const executorViews = executorsQuery.data?.executors ?? [];
  const executorAvailability = useMemo(() => {
    const availability = {} as Record<ExecutorId, boolean>;
    for (const id of EXECUTOR_ORDER) {
      availability[id] = executorViews.find((executor) => executor.id === id)?.health.canRun ?? false;
    }
    return availability;
  }, [executorViews]);
  const executorReady = EXECUTOR_ORDER.some((id) => executorAvailability[id] && conversationSettings.executorEnabled[id]);
  const selectedExecutorId = serverDefaults?.preferredExecutorId ?? conversationSettings.preferredExecutorId ?? "native";
  const selectedExecutor = executorViews.find((executor) => executor.id === selectedExecutorId) ?? null;
  const selectedExecutorName = selectedExecutor?.name ?? (selectedExecutorId ? executorLabel(selectedExecutorId) : "");
  const selectedExecutorUnavailable = Boolean(selectedExecutorId && !executorAvailability[selectedExecutorId]);
  const visibleExecutorIds = EXECUTOR_ORDER.filter((id) => executorAvailability[id] === true);
  const selectedExecutorVisible = visibleExecutorIds.includes(selectedExecutorId);
  const configured = Boolean(selectedExecutor?.effectiveModel);
  const effectiveModel = selectedExecutor?.effectiveModel ?? null;
  const capabilityKey = effectiveModel ? `${effectiveModel.protocol}|${effectiveModel.baseUrl}|${effectiveModel.model}` : "";
  const capabilityQuery = useQuery({
    queryKey: ["modelCapability", capabilityKey],
    queryFn: () => api.modelCapability({
      ...(effectiveModel?.protocol ? { protocol: effectiveModel.protocol } : {}),
      ...(effectiveModel?.baseUrl ? { baseUrl: effectiveModel.baseUrl } : {}),
      ...(effectiveModel?.model ? { model: effectiveModel.model } : {})
    }),
    enabled: configured && modelMenuOpen,
    staleTime: 5 * 60_000
  });
  const capability = capabilityQuery.data?.capability ?? null;
  const teamCapability = selectedExecutor?.teamCapability ?? null;
  const teamUnavailable = Boolean(teamCapability && (teamCapability.state === "unavailable" || teamCapability.state === "probe_failed"));
  const teamOwnerLabel = teamCapability?.owner === "hearth"
    ? "Hearth 编排"
    : teamCapability?.owner === "codex"
      ? "Codex 原生"
      : teamCapability?.owner === "deepseek-harness"
        ? "DSH 原生"
        : "不可用";
  const teamModeLabel = conversationSettings.agentMode === "team"
    ? planMode
      ? "团队 · 计划模式固定单 Agent"
      : `团队 · ${teamOwnerLabel}`
    : "单 Agent";
  const teamNote = teamUnavailable
    ? `团队不可用：${teamCapability?.reason ?? "当前执行器不支持原生团队"}`
    : conversationSettings.agentMode === "team"
      ? planMode
        ? "计划模式固定单 Agent，团队开关不会生效；切回构建模式后恢复。"
        : teamCapability?.owner === "codex"
          ? `Codex 团队已开启，但成员与用量不可见（仅总量）；Codex 内部成员继承 Codex 权限。`
          : teamCapability?.owner === "deepseek-harness"
            ? "DSH 团队已开启；成员共享工作区，写作用域是建议性的，不是锁。"
            : "Hearth 创建只读成员（4 并发 / 8 累计 / 深度 2），按任务复杂度决定是否真的拆分。"
      : null;
  const teamToggleDisabled = !settingsReady
    || (conversationSettings.agentMode === "single" && (planMode || teamUnavailable));
  const installTeamMutation = useMutation({
    mutationFn: () => api.installTeamRuntime(selectedExecutorId as ExecutorId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["executors"] });
    },
    onError: (caught) => setError(caught instanceof Error ? caught.message : "团队运行时安装失败")
  });
  const selectedBinding = selectedExecutor?.modelBinding
    ?? modelRegistryQuery.data?.bindings.find((binding) => binding.executorId === selectedExecutorId)
    ?? null;
  const compatibleModelProfiles = (modelRegistryQuery.data?.profiles ?? [])
    .filter((profile) => selectedBinding?.allowedProtocols.includes(profile.protocol));
  const isWorking = sending || hasRunningTask;
  const hasDraft = Boolean(input.trim() || attachments.length > 0);
  const overLimit = input.trim().length > 500;                    // 新增派生状态
  const canSubmit = !uploading && settingsReady && !selectedExecutorUnavailable && hasDraft && !overLimit; 
  const pausedResumeReference = pausedTask
    ? resumeReferences[pausedTask.id] ?? pausedTaskQuery.data?.resume ?? null
    : null;
  const controlState = sending
    ? "sending"
    : runningTask
      ? "running"
      : pausedTask
        ? "paused"
        : queuedTask
          ? "queued"
          : "idle";
  const primaryControlDisabled = controlState === "sending"
    || (controlState === "running" && (isPausing || isCancelling))
    || (controlState === "paused" && (isResuming || !pausedResumeReference))
    || (controlState === "queued" && (isCancelling || isPausing))
    || (controlState === "idle" && !canSubmit);
  const primaryControlTitle = controlState === "sending"
    ? "正在创建任务"
    : controlState === "running"
      ? `暂停任务：${runningTask?.title ?? "当前任务"}`
      : controlState === "paused"
        ? pausedResumeReference ? `继续任务：${pausedTask?.title ?? "当前任务"}` : "任务缺少可用的恢复检查点"
        : controlState === "queued"
          ? `取消排队：${queuedTask?.title ?? "当前任务"}`
          : selectedExecutorUnavailable
            ? "当前锁定的执行器不可用"
            : hasDraft
              ? "发送"
              : "输入内容后发送";
  function onPrimaryControl(): void {
    if (controlState === "running") {
      void pauseRunningTask();
    } else if (controlState === "paused") {
      void resumePausedTask();
    } else if (controlState === "queued") {
      void cancelQueuedTask();
    } else if (controlState === "idle") {
      void send();
    }
  }
  const modelName = effectiveModel?.model?.trim() || "未绑定模型";
  const providerName = effectiveModel?.providerName ?? "";
  const reasoningEffort: ReasoningEffort = reasoningDraft
    ?? executorSettingsQuery.data?.settings.reasoningEffort
    ?? effectiveModel?.reasoningEffort
    ?? "max";
  const contextWindowTokens = contextUsage?.contextWindowTokens
    ?? effectiveModel?.contextWindowTokens
    ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
  const contextBreakdown = contextUsage?.breakdown ?? {};
  const waitingForExecutorUsage = contextUsage?.source === "pending";
  const usageUnknown = !contextUsage || waitingForExecutorUsage;
  // "Used" is the prompt token count of the last model request. Provider
  // measurements are authoritative; an estimate is only shown while a chat
  // request is in flight. Never present a visible-message guess as actual
  // context consumption.
  const usedTokens = contextUsage ? Math.max(0, contextUsage.inputTokens) : 0;
  const contextPercentValue = contextWindowTokens > 0 ? Math.min(100, (usedTokens / contextWindowTokens) * 100) : 0;
  const contextPercent = Math.round(contextPercentValue);
  const contextPercentLabel = usedTokens > 0 && contextPercentValue < 0.1
    ? "<0.1%"
    : usedTokens > 0 && contextPercentValue < 1
      ? `${contextPercentValue.toFixed(1)}%`
      : `${contextPercent}%`;
  const contextCompactAt = Math.floor(contextWindowTokens * 0.8);
  const contextBreakdownLabels: Record<string, string> = {
    system: "系统提示词",
    project: "项目",
    conversation: "对话摘要",
    conversation_tasks: "会话任务",
    history: "对话历史",
    personal: "个人上下文",
    memory: "记忆",
    library: "资料库",
    skill: "技能",
    attachments: "附件",
    user: "本轮输入",
    task: "任务上下文",
    executor: "执行器",
    tools: "工具定义",
    tool_results: "工具输出",
    other: "其他"
  };
  const baseBreakdownRows = Object.entries(contextBreakdown)
    .filter(([, tokens]) => typeof tokens === "number" && tokens > 0)
    .map(([key, tokens]) => [contextBreakdownLabels[key] ?? key, tokens as number] as [string, number]);
  const contextBreakdownRows = usageUnknown
    ? []
    : contextUsage?.source === "measured"
      ? (() => {
          const rows = [...baseBreakdownRows];
          const described = baseBreakdownRows.reduce((sum, [, tokens]) => sum + tokens, 0);
          if (usedTokens > described) rows.push(["其他", usedTokens - described]);
          return rows;
        })()
      : baseBreakdownRows;
  const contextUsageLabel = waitingForExecutorUsage
    ? "等待执行器实测"
    : !contextUsage
      ? "尚未实测"
      : contextUsage.source === "measured"
        ? contextUsage.scope === "task" ? "执行器实测（最近一次任务）" : "模型实测"
        : "估算";
  const contextTitle = [
    usageUnknown
      ? `上下文窗口：${formatTokens(contextWindowTokens)}，等待本轮请求的实测用量`
      : `上下文窗口：已用 ${formatTokens(usedTokens)} / ${formatTokens(contextWindowTokens)}（${contextPercentLabel}）`,
    ...contextBreakdownRows.map(([label, tokens]) => `${label} ${formatTokens(tokens)}`),
    `统计口径：${contextUsageLabel}`,
    `自动压缩：${formatTokens(contextCompactAt)}（80%）`
  ].join("\n");

  const page = { queryClient, selection, bottomRef, composerRef, workspacePreview, currentGoal, hasActiveGoal, currentPlan, activeMode, activeModeOption, mcpServersQuery, skills, mcpServers, selectedSkill, selectedMcpServers, slashMatches, slashOpen, installSkillMutation, mcpSearchMutation, installMcpMutation, probeMcpMutation, toggleMcpMutation, deleteMcpMutation, tasks, conversationTasks, latestNativeTaskId, current, projects, activeProject, conversationSettings, settingsReady, visibleMessages, runs, queuedTask, pausedTask, timeline, openPreview, closePreview, executorViews, executorAvailability, executorReady, selectedExecutorId, selectedExecutor, selectedExecutorName, selectedExecutorUnavailable, visibleExecutorIds, selectedExecutorVisible, configured, capability, teamCapability, teamUnavailable, teamModeLabel, teamNote, teamToggleDisabled, installTeamMutation, selectedBinding, compatibleModelProfiles, isWorking, controlState, primaryControlDisabled, primaryControlTitle, modelName, providerName, reasoningEffort, contextWindowTokens, usageUnknown, usedTokens, contextPercent, contextPercentLabel, contextCompactAt, contextBreakdownRows, contextUsageLabel, contextTitle, conversationId, messages, input, setInput, attachments, setAttachments, uploading, sending, streaming, streamingStatus, reasoning, setGoalMode, goalDialogOpen, setGoalDialogOpen, goalSettings, setGoalSettings, goalBusy, goalManageMode, setGoalManageMode, setPlanMode, planDialogOpen, setPlanDialogOpen, planBusy, queue, setQueue, chatExecutions, error, setError, pendingProjectId, setPendingProjectId, panelOpen, workspaceWidth, setWorkspaceWidth, workspaceTabs, activePreviewKey, setActivePreviewKey, draggingFiles, selectedSkillId, setSelectedSkillId, selectedMcpServerIds, setSelectedMcpServerIds, mcpPanelOpen, setMcpPanelOpen, skillPanelOpen, setSkillPanelOpen, skillQuery, setSkillQuery, skillSourceInput, setSkillSourceInput, skillRegistry, skillRegistryQuery, skillRegistryBusy, mcpQuery, setMcpQuery, mcpNotice, setMcpNotice, mcpInstallCandidate, setMcpInstallCandidate, mcpInstallValues, slashIndex, modelMenuOpen, setModelMenuOpen, savingEffort, isCancelling, isPausing, isResuming, switchingModel, isLeavingProject, contextUsage, skillInstallRequest, setSkillInstallRequest, skillNotice, setSkillNotice, searchSkillRegistry, openWorkspace, beginWorkspaceResize, moveWorkspaceResize, endWorkspaceResize, nudgeWorkspaceResize, closeWorkspace, toggleAgentMode, choosePermissionProfile, chooseExecutor, changeReasoningEffort, changeModel, onComposerPaste, onComposerDragEnter, onComposerDragOver, onComposerDragLeave, onComposerDrop, exitToBuildMode, runGoalAction, runPlanAction, send, resendLast, failedOutgoing, cancelQueuedTask, leaveProjectConversation, onComposerKeyDown, chooseSkill, chooseMcpServer, toggleMcpServer, runMcpSearch, beginMcpInstall, setMcpInstallValue, submitMcpInstall, removeMcpServer, chooseComposerCommand, onPrimaryControl };
  return <ChatPageView page={page} />;
}
export { MessageAttachmentChip } from "./chat/ChatPageParts.tsx";
