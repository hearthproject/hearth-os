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

const PENDING_SETTINGS: ConversationSettings = {
  executorEnabled: { native: true, codex: false, "deepseek-harness": false },
  approvalMode: "workspace",
  permissionProfile: "workspace",
  preferredExecutorId: "native",
  agentMode: "single"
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


import { isTaskNoise } from "./ChatPageParts.tsx";

export function useChatPageData({ resetConversationView, recoverMissingConversation, dispatch }: {
  resetConversationView: (id: string | null) => void;
  recoverMissingConversation: () => void;
  dispatch: (outgoing: any) => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const location = useLocation();
  const selection = useChatSelection();
  const [conversationId, setConversationId] = useState<string | null>(() => {
    const returned = (location.state as { conversationId?: string } | null)?.conversationId;
    return returned ?? localStorage.getItem("hearth.conversation");
  });
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [liveRuns, setLiveRuns] = useState<RunInfo[]>([]);
  // The plugin center's one-sentence entry navigates here with the sentence as a draft.
  const [input, setInput] = useState(() => {
    const draft = (location.state as { draft?: unknown } | null)?.draft;
    return typeof draft === "string" ? draft : "";
  });
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [streaming, setStreaming] = useState("");
  const [streamingStatus, setStreamingStatus] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [goalMode, setGoalMode] = useState(false);
  const [goalDialogOpen, setGoalDialogOpen] = useState(false);
  const [goalSettings, setGoalSettings] = useState<GoalSettingsInput>({
    reviewPolicy: "human_on_risk"
  });
  const [goalBusy, setGoalBusy] = useState(false);
  const [goalManageMode, setGoalManageMode] = useState<GoalManageMode | null>(null);
  const [planMode, setPlanMode] = useState(false);
  const [planDialogOpen, setPlanDialogOpen] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const [queue, setQueue] = useState<OutgoingMessage[]>([]);
  const [failedOutgoing, setFailedOutgoing] = useState<OutgoingMessage | null>(null);
  const [chatExecutions, setChatExecutions] = useState<Record<string, ChatExecution>>({});
  const [error, setError] = useState<string | null>(null);
  const [draftSettings, setDraftSettings] = useState<ConversationSettings | null>(null);
  const [pendingProjectId, setPendingProjectId] = useState<string | null>(() => getChatSelection().pendingProjectId);
  const [panelOpen, setPanelOpen] = useState(false);
  const [workspaceWidth, setWorkspaceWidth] = useState<number>(initialWorkspaceWidth);
  const [workspaceTabs, setWorkspaceTabs] = useState<PreviewTarget[]>([]);
  const [activePreviewKey, setActivePreviewKey] = useState<string | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(() => new URLSearchParams(location.search).get("skill"));
  const [selectedMcpServerIds, setSelectedMcpServerIds] = useState<string[]>(() =>
    (new URLSearchParams(location.search).get("mcp") ?? "").split(",").map((item) => item.trim()).filter(Boolean)
  );
  const mcpParamApplied = useRef(false);
  const [mcpPanelOpen, setMcpPanelOpen] = useState(false);
  const [skillPanelOpen, setSkillPanelOpen] = useState(false);
  const [skillQuery, setSkillQuery] = useState("");
  const [skillSourceInput, setSkillSourceInput] = useState("");
  const [skillRegistry, setSkillRegistry] = useState<Array<{ repo: string; source: string; skillPath: string | null; ref: string | null; description: string }>>([]);
  const [skillRegistryQuery, setSkillRegistryQuery] = useState<string | null>(null);
  const [skillRegistryBusy, setSkillRegistryBusy] = useState(false);
  const [mcpQuery, setMcpQuery] = useState("");
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);
  const [mcpInstallCandidate, setMcpInstallCandidate] = useState<McpRegistryCandidate | null>(null);
  const [mcpInstallValues, setMcpInstallValues] = useState<{ env: Record<string, string>; headers: Record<string, string> }>({ env: {}, headers: {} });
  const [slashIndex, setSlashIndex] = useState(0);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [savingEffort, setSavingEffort] = useState(false);
  const [reasoningDraft, setReasoningDraft] = useState<ReasoningEffort | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isPausing, setIsPausing] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [followUpNotice, setFollowUpNotice] = useState<string | null>(null);
  const [resumeReferences, setResumeReferences] = useState<Record<string, TaskResumeReference>>({});
  const [isLeavingProject, setIsLeavingProject] = useState(false);
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  const [skillInstallRequest, setSkillInstallRequest] = useState<{ source: string } | null>(null);
  const [skillNotice, setSkillNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const conversationIdRef = useRef<string | null>(conversationId);
  const handledSelectionNonce = useRef(selection.nonce);
  const panelConversationRef = useRef<string | null>(conversationId);
  const queuedDispatchRef = useRef(false);
  const dragDepthRef = useRef(0);
  const workspaceResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const workspaceWidthRef = useRef(workspaceWidth);
  const draftsRef = useRef(new Map<string, ConversationDraft>());
  const messagesOwnerRef = useRef<string | null>(null);
  const workspacePreview = useMemo(
    () => workspaceTabs.find((tab) => previewKeyOf(tab) === activePreviewKey) ?? null,
    [workspaceTabs, activePreviewKey]
  );

  useEffect(() => {
    if (!activePreviewKey) return;
    if (workspaceTabs.some((tab) => previewKeyOf(tab) === activePreviewKey)) return;
    // 关掉当前标签页时回到最后一个仍打开的预览，和浏览器行为一致。
    const fallback = workspaceTabs[workspaceTabs.length - 1];
    setActivePreviewKey(fallback ? previewKeyOf(fallback) : null);
  }, [workspaceTabs, activePreviewKey]);

  const conversationsQuery = useQuery({ queryKey: ["conversations"], queryFn: api.conversations, refetchInterval: 30_000 });
  const tasksQuery = useQuery({ queryKey: ["tasks"], queryFn: api.tasks, refetchInterval: 30_000 });
  const conversationQuery = useQuery({
    queryKey: ["conversation", conversationId],
    queryFn: () => api.conversation(conversationId as string),
    enabled: Boolean(conversationId),
    retry: false
  });
  const goalsQuery = useQuery({
    queryKey: ["goals", conversationId],
    queryFn: () => api.goals(conversationId as string),
    enabled: Boolean(conversationId),
    staleTime: 10_000
  });
  const goalViews = goalsQuery.data?.goals ?? [];
  const currentGoal = goalViews.find((view) => !TERMINAL_GOAL_STATES.has(view.goal.currentState)) ?? goalViews[0] ?? null;
  const hasActiveGoal = Boolean(currentGoal && !TERMINAL_GOAL_STATES.has(currentGoal.goal.currentState));
  const plansQuery = useQuery({
    queryKey: ["plans", conversationId],
    queryFn: () => api.plans(conversationId as string),
    enabled: Boolean(conversationId),
    staleTime: 5_000
  });
  const planViews = plansQuery.data?.plans ?? [];
  const currentPlan = planViews.find((view) => !["completed", "cancelled"].includes(view.stage))
    ?? planViews[0]
    ?? null;
  const hasActivePlan = Boolean(currentPlan && !["completed", "cancelled"].includes(currentPlan.stage));
  // 执行模式是单选：目标 > 计划 > 普通对话，后选的模式会替换前一个。
  const activeMode: ComposerModeId = (goalMode || hasActiveGoal) ? "goal" : planMode ? "plan" : "full";
  const activeModeOption = COMPOSER_MODES.find((mode) => mode.id === activeMode) ?? COMPOSER_MODES[0]!;
  const skillsQuery = useQuery({ queryKey: ["skills"], queryFn: api.skills, staleTime: 30_000 });
  const mcpServersQuery = useQuery({ queryKey: ["mcpServers"], queryFn: api.mcpServers, staleTime: 15_000 });
  const executorsQuery = useQuery({ queryKey: ["executors"], queryFn: api.executors, refetchInterval: 20_000 });
  const modelRegistryQuery = useQuery({ queryKey: ["modelRegistry"], queryFn: api.modelRegistry, staleTime: 30_000 });
  const executorSettingsQuery = useQuery({ queryKey: ["executorSettings"], queryFn: api.executorSettings, staleTime: 30_000 });
  const conversationDefaultsQuery = useQuery({ queryKey: ["conversationDefaults"], queryFn: api.conversationDefaults, staleTime: Infinity });
  const conversations = conversationsQuery.data?.conversations ?? [];
  const skills = skillsQuery.data?.skills ?? [];
  const mcpServers = mcpServersQuery.data?.servers ?? [];
  useEffect(() => {
    if (mcpParamApplied.current || mcpServers.length === 0) return;
    mcpParamApplied.current = true;
    setSelectedMcpServerIds((current) => current.filter((id) => {
      const server = mcpServers.find((item) => item.id === id);
      return Boolean(server?.enabled && server.status === "ready");
    }));
  }, [mcpServers]);
  const selectedSkill = useMemo(() => skills.find((skill) => skill.id === selectedSkillId) ?? null, [skills, selectedSkillId]);
  const selectedMcpServers = useMemo(
    () => selectedMcpServerIds.flatMap((id) => {
      const server = mcpServers.find((item) => item.id === id);
      return server ? [server] : [];
    }),
    [mcpServers, selectedMcpServerIds]
  );
  const isGoalCommand = /^\/goal(?:\s|$)/i.test(input.trimStart());
  const isPlanCommand = /^\/plan(?:\s|$)/i.test(input.trimStart());
  const isFullCommand = /^\/full(?:\s|$)/i.test(input.trimStart());
  const isMcpCommand = /^\/mcp(?:\s|$)/i.test(input.trimStart());
  const isSkillCommand = /^\/skill(?:\s|$)/i.test(input.trimStart());
  const commandHasArgument = /^\/(?:goal|plan|full|mcp|skill)\s+\S/i.test(input.trimStart());
  const slashTerm = !commandHasArgument && input.startsWith("/") && !input.startsWith("//")
    ? input.slice(1).trim().toLocaleLowerCase()
    : null;
  const slashCommandMatches = useMemo(() => slashTerm === null ? [] : COMPOSER_COMMANDS.filter((command) => {
    if (!slashTerm) return true;
    return `${command.command} ${command.description}`.toLocaleLowerCase().includes(slashTerm);
  }), [slashTerm]);
  const slashSkillMatches = useMemo(() => slashTerm === null ? [] : skills.filter((skill) => {
    if (!slashTerm) return true;
    return `${skill.name} ${skill.descriptionZh ?? skill.manifest.description} ${skill.id}`.toLocaleLowerCase().includes(slashTerm);
  }).slice(0, 8), [slashTerm, skills]);
  const slashMcpMatches = useMemo(() => slashTerm === null ? [] : mcpServers.filter((server) => {
    if (!slashTerm) return true;
    return `${server.name} ${server.tools.map((tool) => tool.name).join(" ")}`.toLocaleLowerCase().includes(slashTerm);
  }).slice(0, 6), [slashTerm, mcpServers]);
  const slashMatches = useMemo(
    () => [
      ...slashCommandMatches.map((command) => ({ kind: "command" as const, command })),
      ...slashSkillMatches.map((skill) => ({ kind: "skill" as const, skill })),
      ...slashMcpMatches.map((server) => ({ kind: "mcp" as const, server }))
    ],
    [slashCommandMatches, slashSkillMatches, slashMcpMatches]
  );
  const slashOpen = slashTerm !== null && !selectedSkill && !sending;

  const installSkillMutation = useMutation({
    mutationFn: api.installSkill,
    onSuccess: (result) => {
      setSkillInstallRequest(null);
      setSkillSourceInput("");
      setSelectedSkillId(result.skill.id);
      setSkillNotice(`已安装「${result.skill.name}」，已加入本轮任务。`);
      void queryClient.invalidateQueries({ queryKey: ["skills"] });
      void queryClient.invalidateQueries({ queryKey: ["library-tree"] });
      void queryClient.invalidateQueries({ queryKey: ["library-status"] });
    },
    onError: (error) => setSkillNotice(error instanceof Error ? error.message : "安装失败")
  });
  async function searchSkillRegistry(query: string): Promise<void> {
    const trimmed = query.trim();
    if (!trimmed || skillRegistryBusy) return;
    setSkillRegistryBusy(true);
    setSkillNotice(null);
    try {
      const result = await api.searchSkillRegistry({ q: trimmed });
      setSkillRegistry(result.candidates);
      setSkillRegistryQuery(trimmed);
      if (result.candidates.length === 0) setSkillNotice(`没有找到与「${trimmed}」匹配的 GitHub 技能，换个关键词试试。`);
    } catch (error) {
      setSkillNotice(error instanceof Error ? error.message : "技能搜索失败");
    } finally {
      setSkillRegistryBusy(false);
    }
  }
  const mcpSearchMutation = useMutation({
    mutationFn: (query: string) => api.searchMcpRegistry({ q: query, limit: 20 }),
    onError: (error) => setMcpNotice(error instanceof Error ? error.message : "MCP Registry 搜索失败")
  });
  const installMcpMutation = useMutation({
    mutationFn: (input: { candidate: McpRegistryCandidate; env: Record<string, string>; headers: Record<string, string> }) => {
      const env = compactMcpValues(input.env);
      const headers = compactMcpValues(input.headers);
      return api.installMcpRegistry({
        serverName: input.candidate.serverName,
        ...(env ? { env } : {}),
        ...(headers ? { headers } : {})
      });
    },
    onSuccess: ({ server }) => {
      setMcpNotice(`已安装「${server.name}」，并加入本次任务。`);
      setMcpInstallCandidate(null);
      setMcpInstallValues({ env: {}, headers: {} });
      setSelectedMcpServerIds((current) => current.includes(server.id)
        ? current
        : current.length >= MAX_SELECTED_MCP_SERVERS ? current : [...current, server.id]);
      void queryClient.invalidateQueries({ queryKey: ["mcpServers"] });
      void queryClient.invalidateQueries({ queryKey: ["library-tree"] });
      void queryClient.invalidateQueries({ queryKey: ["library-status"] });
    },
    onError: (error) => setMcpNotice(error instanceof Error ? error.message : "MCP 安装失败")
  });
  const probeMcpMutation = useMutation({
    mutationFn: api.probeMcpServer,
    onSuccess: ({ server }) => {
      setMcpNotice(server.status === "ready" ? `「${server.name}」已连接。` : `连接失败：${server.error ?? "未知错误"}`);
      void queryClient.invalidateQueries({ queryKey: ["mcpServers"] });
      void queryClient.invalidateQueries({ queryKey: ["library-tree"] });
    },
    onError: (error) => setMcpNotice(error instanceof Error ? error.message : "MCP 连接失败")
  });
  const toggleMcpMutation = useMutation({
    mutationFn: ({ server, enabled }: { server: McpServerView; enabled: boolean }) =>
      api.updateMcpServer(server.id, { enabled }),
    onSuccess: ({ server }) => {
      if (!server.enabled) {
        setSelectedMcpServerIds((current) => current.filter((id) => id !== server.id));
        setMcpNotice(`已停用「${server.name}」。`);
      } else {
        setMcpNotice(server.status === "ready"
          ? `已启用并连接「${server.name}」。`
          : `已启用「${server.name}」，但连接失败：${server.error ?? "未知错误"}`);
      }
      void queryClient.invalidateQueries({ queryKey: ["mcpServers"] });
      void queryClient.invalidateQueries({ queryKey: ["library-tree"] });
    },
    onError: (error) => setMcpNotice(error instanceof Error ? error.message : "MCP 状态更新失败")
  });
  const deleteMcpMutation = useMutation({
    mutationFn: api.deleteMcpServer,
    onSuccess: (_result, serverId) => {
      const server = mcpServers.find((item) => item.id === serverId);
      setSelectedMcpServerIds((current) => current.filter((id) => id !== serverId));
      setMcpNotice(server ? `已从资料库移除「${server.name}」。` : "已移除 MCP 服务器。");
      void queryClient.invalidateQueries({ queryKey: ["mcpServers"] });
      void queryClient.invalidateQueries({ queryKey: ["library-tree"] });
      void queryClient.invalidateQueries({ queryKey: ["library-status"] });
    },
    onError: (error) => setMcpNotice(error instanceof Error ? error.message : "MCP 卸载失败")
  });
  const tasks = tasksQuery.data?.tasks ?? [];
  const conversationTasks = useMemo(
    () => conversationId ? tasks.filter((task) => task.conversationId === conversationId) : [],
    [tasks, conversationId]
  );
  // The system-prompt inspector is only meaningful for the most recent native
  // task: that is the run whose measured usage the popover is showing.
  const latestNativeTaskId = useMemo(() => {
    const native = conversationTasks
      .filter((task) => (task.executorId ?? "native") === "native")
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return native[0]?.id ?? null;
  }, [conversationTasks]);
  const current = useMemo(() => conversations.find((item) => item.id === conversationId) ?? null, [conversations, conversationId]);
  const projectsQuery = useQuery({ queryKey: ["projects"], queryFn: api.projects, refetchInterval: 30_000 });
  const projects = projectsQuery.data?.projects ?? [];
  const projectsById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const activeProject = current?.projectId
    ? projectsById.get(current.projectId) ?? null
    : pendingProjectId
      ? projectsById.get(pendingProjectId) ?? null
      : null;
  const serverDefaults = conversationDefaultsQuery.data?.settings ?? null;
  const rawSettings = current?.settings
    ?? conversationQuery.data?.conversation.settings
    ?? draftSettings
    ?? serverDefaults
    ?? PENDING_SETTINGS;
  const conversationSettings: ConversationSettings = rawSettings;
  const settingsReady = conversationId
    ? Boolean(current || conversationQuery.data)
    : Boolean(serverDefaults);
  useEffect(() => {
    // 只在当前会话的设置真正加载完成后同步计划模式；否则切换会话时会沿用它会话的旧值。
    if (!settingsReady) return;
    setPlanMode(conversationSettings.collaborationMode === "plan");
  }, [conversationId, settingsReady, conversationSettings.collaborationMode]);

  const visibleMessages = useMemo(() => messages.filter((message) => !isTaskNoise(message)), [messages]);
  const runs = useMemo(() => {
    const next: RunInfo[] = [];
    const seen = new Set<string>();
    for (const task of conversationTasks) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      next.push({
        id: task.id,
        title: task.title,
        status: task.status,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        executorId: task.executorId ?? null
      });
    }
    for (const task of liveRuns) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      next.push(task);
    }
    return next;
  }, [conversationTasks, liveRuns]);
  const runningTask = useMemo(() => runs.find((task) => task.status === "running") ?? null, [runs]);
  const queuedTask = useMemo(() => runs.find((task) => task.status === "queued") ?? null, [runs]);
  const pausedTask = useMemo(() => runs.find((task) => task.status === "paused") ?? null, [runs]);
  const hasRunningTask = Boolean(runningTask || queuedTask);
  const pausedTaskQuery = useQuery({
    queryKey: ["task", pausedTask?.id],
    queryFn: () => api.task(pausedTask?.id as string),
    enabled: Boolean(pausedTask?.id)
  });
  useEffect(() => {
    const reference = pausedTaskQuery.data?.resume;
    if (!pausedTask || !reference) return;
    setResumeReferences((current) => current[pausedTask.id] ? current : { ...current, [pausedTask.id]: reference });
  }, [pausedTask?.id, pausedTaskQuery.data?.resume]);
  useEffect(() => {
    if (!conversationQuery.data || sending) return;
    const persisted = asContextUsage(conversationQuery.data.contextUsage);
    if (!persisted) return;
    // While a task runs, only its own measured snapshot may replace the
    // pending placeholder; an older chat measurement belongs to another model.
    if (hasRunningTask && persisted.scope !== "task") return;
    setContextUsage((previous) => preferContextUsage(previous, persisted));
  }, [conversationQuery.data?.contextUsage, conversationId, sending, hasRunningTask]);
  useEffect(() => {
    if (!conversationId || !hasRunningTask) return;
    // Executors report measured prompt usage while the task runs. Refresh the
    // persisted snapshot every few seconds so the gauge is not stuck at the
    // pre-dispatch placeholder.
    const timer = window.setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] });
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [conversationId, hasRunningTask, queryClient]);
  useEffect(() => {
    if (!hasRunningTask) setIsCancelling(false);
  }, [hasRunningTask]);
  const timeline = useMemo<Array<TimelineMessage | TimelineRun>>(() => [
    ...visibleMessages.map((message): TimelineMessage => ({ kind: "message", key: `m:${message.id}`, at: message.createdAt, message })),
    ...runs.map((task): TimelineRun => ({ kind: "run", key: `r:${task.id}`, at: task.createdAt, task }))
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), [visibleMessages, runs]);

  useEffect(() => {
    if (!conversationQuery.data || sending) return;
    const owner = conversationQuery.data.conversation.id;
    const nextMessages = conversationQuery.data.messages;
    // 换会话时必须整段替换：旧逻辑用“谁更长留谁”，切到消息更少的会话会残留上一个会话的内容。
    if (messagesOwnerRef.current !== owner) {
      messagesOwnerRef.current = owner;
      setMessages(nextMessages);
      return;
    }
    setMessages((prev) => (nextMessages.length >= prev.length ? nextMessages : prev));
  }, [conversationQuery.data, sending]);

  useEffect(() => {
    if (!conversationQuery.isError) return;
    if (conversationQuery.error instanceof ApiError && conversationQuery.error.status === 404) {
      recoverMissingConversation();
    }
  }, [conversationQuery.isError, conversationQuery.error]);

  useEffect(() => {
    conversationIdRef.current = conversationId;
  }, [conversationId]);

  useEffect(() => {
    if (selection.nonce === handledSelectionNonce.current) return;
    handledSelectionNonce.current = selection.nonce;
    if (sending) return;
    resetConversationView(selection.conversationId);
    setPendingProjectId(selection.pendingProjectId);
    setError(null);
  }, [selection.nonce]);

  useEffect(() => {
    syncChatSelection(conversationId, pendingProjectId);
  }, [conversationId, pendingProjectId]);

  useEffect(() => {
    setChatBusy(sending || uploading);
  }, [sending, uploading]);

  useEffect(() => () => setChatBusy(false), []);

  useEffect(() => {
    if (panelConversationRef.current === conversationId) return;
    panelConversationRef.current = conversationId;
    setPanelOpen(false);
    setWorkspaceTabs([]);
    setActivePreviewKey(null);
  }, [conversationId]);

  useEffect(() => {
    setSlashIndex(0);
  }, [input]);

  useEffect(() => {
    if (!selectedSkillId) return;
    if (skillsQuery.isLoading) return;
    if (!skills.some((skill) => skill.id === selectedSkillId)) setSelectedSkillId(null);
  }, [selectedSkillId, skills, skillsQuery.isLoading]);

  useEffect(() => {
    if (mcpServersQuery.isLoading || selectedMcpServerIds.length === 0) return;
    const usable = new Set(mcpServers.filter((server) => server.enabled && server.status === "ready").map((server) => server.id));
    setSelectedMcpServerIds((current) => {
      const next = current.filter((id) => usable.has(id));
      return next.length === current.length ? current : next;
    });
  }, [mcpServers, mcpServersQuery.isLoading, selectedMcpServerIds.length]);

  useEffect(() => {
    const element = composerRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 132)}px`;
  }, [input]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ behavior: sending || streaming ? "auto" : "smooth", block: "end" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [messages.length, streaming, sending, runs.length]);

  useEffect(() => {
    if (sending || queuedDispatchRef.current || queue.length === 0) return;
    if (hasRunningTask) return;
    const [next, ...rest] = queue;
    if (!next) return;
    queuedDispatchRef.current = true;
    setQueue(rest);
    void dispatch(next).finally(() => {
      queuedDispatchRef.current = false;
    });
  }, [queue, sending, hasRunningTask]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    workspaceWidthRef.current = workspaceWidth;
    try {
      localStorage.setItem(WORKSPACE_WIDTH_KEY, String(workspaceWidth));
    } catch {
      // Width persistence is optional.
    }
  }, [workspaceWidth]);

  useEffect(() => {
    const onWindowResize = () => setWorkspaceWidth((width) => clampWorkspaceWidth(width));
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, []);
  return { queryClient, location, selection, mcpParamApplied, abortRef, bottomRef, composerRef, conversationIdRef, handledSelectionNonce, panelConversationRef, queuedDispatchRef, dragDepthRef, workspaceResizeRef, workspaceWidthRef, draftsRef, messagesOwnerRef, workspacePreview, conversationsQuery, tasksQuery, conversationQuery, goalsQuery, goalViews, currentGoal, hasActiveGoal, plansQuery, planViews, currentPlan, hasActivePlan, activeMode, activeModeOption, skillsQuery, mcpServersQuery, executorsQuery, modelRegistryQuery, executorSettingsQuery, conversationDefaultsQuery, conversations, skills, mcpServers, selectedSkill, selectedMcpServers, isGoalCommand, isPlanCommand, isFullCommand, isMcpCommand, isSkillCommand, commandHasArgument, slashTerm, slashCommandMatches, slashSkillMatches, slashMcpMatches, slashMatches, slashOpen, installSkillMutation, mcpSearchMutation, installMcpMutation, probeMcpMutation, toggleMcpMutation, deleteMcpMutation, tasks, conversationTasks, latestNativeTaskId, current, projectsQuery, projects, projectsById, activeProject, serverDefaults, rawSettings, conversationSettings, settingsReady, visibleMessages, runs, runningTask, queuedTask, pausedTask, hasRunningTask, pausedTaskQuery, timeline, conversationId, setConversationId, messages, setMessages, liveRuns, setLiveRuns, input, setInput, attachments, setAttachments, uploading, setUploading, sending, setSending, streaming, setStreaming, streamingStatus, setStreamingStatus, reasoning, setReasoning, goalMode, setGoalMode, goalDialogOpen, setGoalDialogOpen, goalSettings, setGoalSettings, goalBusy, setGoalBusy, goalManageMode, setGoalManageMode, planMode, setPlanMode, planDialogOpen, setPlanDialogOpen, planBusy, setPlanBusy, queue, setQueue, failedOutgoing, setFailedOutgoing, chatExecutions, setChatExecutions, error, setError, draftSettings, setDraftSettings, pendingProjectId, setPendingProjectId, panelOpen, setPanelOpen, workspaceWidth, setWorkspaceWidth, workspaceTabs, setWorkspaceTabs, activePreviewKey, setActivePreviewKey, draggingFiles, setDraggingFiles, selectedSkillId, setSelectedSkillId, selectedMcpServerIds, setSelectedMcpServerIds, mcpPanelOpen, setMcpPanelOpen, skillPanelOpen, setSkillPanelOpen, skillQuery, setSkillQuery, skillSourceInput, setSkillSourceInput, skillRegistry, setSkillRegistry, skillRegistryQuery, setSkillRegistryQuery, skillRegistryBusy, setSkillRegistryBusy, mcpQuery, setMcpQuery, mcpNotice, setMcpNotice, mcpInstallCandidate, setMcpInstallCandidate, mcpInstallValues, setMcpInstallValues, slashIndex, setSlashIndex, modelMenuOpen, setModelMenuOpen, savingEffort, setSavingEffort, reasoningDraft, setReasoningDraft, isCancelling, setIsCancelling, isPausing, setIsPausing, isResuming, setIsResuming, switchingModel, setSwitchingModel, followUpNotice, setFollowUpNotice, resumeReferences, setResumeReferences, isLeavingProject, setIsLeavingProject, contextUsage, setContextUsage, skillInstallRequest, setSkillInstallRequest, skillNotice, setSkillNotice, searchSkillRegistry };
}
