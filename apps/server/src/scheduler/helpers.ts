import { isTextDraftTask, DRAFT_INSTRUCTION } from "../draft-intent.ts";
import { createHash, randomUUID } from "node:crypto";
import { EXECUTION_PROFILES } from "@hearth/core";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type {
  AgentCheckpoint,
  AgentFailure,
  AgentMessage,
  AgentResumeState,
  AgentToolAuthorization,
  AgentToolAuthorizationRequest,
  RuntimeEvent,
  SubagentType
} from "@hearth/agent-runtime";
import { deserializeAgentState, inspectJournal, journalPathFor, killWindowsProcessTree, resolveDesktopFilePath, CODING_RUN_BUDGET } from "@hearth/agent-runtime";
import { checkpointSnapshotFromEvent, RUNTIME_CHECKPOINT_EVENT, runtimeJournalEvents, SqliteRuntimeJournal } from "../sqlite-runtime-journal.ts";
import type { ApprovalMode, BudgetDimension, BudgetExhaustion, ContextItem, ContextSettings, ContextUsageSnapshot, DelegationJob, DelegationResult, ExecutorId, ExecutorSettings, FailureCause, FailureDiagnosis, HandoffPacket, HandoffRecord, RunBudget, RunCheckpointProof, RunCheckpointRecord, RunRecord, TaskError, TaskFollowUpRecord, TaskLease, TaskPauseResult, TaskProgressDetail, TaskRecord, TaskResumeReference, TeamOutcome } from "@hearth/core";
import { runCodex } from "@hearth/codex-executor";
import type { DshApprovalOutcome, DshApprovalRequest, DshContextEvent } from "@hearth/deepseek-executor";
import type { ApprovalRequest, ApprovalManager, PendingToolApproval, ToolApprovalDecision } from "../approvals.ts";
import type { HostKernel } from "../host-kernel.ts";
import { actionDigest, decideActionPolicy, resolveAction, type ActionFileTarget, type ActionProposal, type PermissionMode, type ResolvedAction } from "../action-resolver.ts";
import { createFileArtifact, missingExpectedOutputs, publishArtifacts } from "../artifacts.ts";
import { diffWorkspace, formatChangeManifest, snapshotWorkspace, type WorkspaceSnapshot } from "../change-manifest.ts";
import { BROWSER_ENABLED, BROWSER_EVIDENCE_DIR, BROWSER_EXTENSION_TOKEN_PATH, BROWSER_MCP_OUTPUT_DIR, BROWSER_PROFILE_DIR, BROWSER_RECIPE_DIR, BROWSER_STATE_PATH, CONTEXT_BLOB_DIR, DOSSIER_DIR, EXECUTOR_SETTINGS_PATH, GIT_CACHE_DIR, MASTER_KEY_PATH, MODEL_SETTINGS_PATH, REPO_ROOT, SOURCE_CONTENT_DIR, WORKSPACE_DIR } from "../config.ts";
import { DossierStore } from "../dossier.ts";
import { rememberSystemContext } from "../system-context-registry.ts";
import { TenantError, TenantRegistry } from "../tenants/quota.ts";
import { BrowserEvidenceStore } from "../browser-evidence.ts";
import { BrowserService } from "../browser-service.ts";
import { BrowserSessionManager, redactBrowserUrl, type BrowserTakeoverKind } from "../browser-session.ts";
import { SecretBox } from "../secrets.ts";
import { createBrowserTools } from "../browser-tools.ts";
import { browserToolSecrets, redactBrowserToolArguments, redactKnownSecrets, sanitizeNativeCheckpoint } from "../browser-redaction.ts";
import { ContextService, estimateTokens } from "../context.ts";
import { DelegationError, DelegationService } from "../delegation.ts";
import type { BackgroundToolService } from "../background-tools.ts";
import type { ConversationContextService } from "../conversation-context.ts";
import { diagnoseFailure } from "../context-diagnosis.ts";
import { classifyFailure, decideFailure, evaluateHandoff, isExecutorFailureCause, type FailureDecision } from "../context-policy.ts";
import { ContextProjector } from "../context-projector.ts";
import { maybeModelSummary } from "../context-summary.ts";
import { HandoffService } from "../handoff.ts";
import { loadExecutorSettings } from "../executor-settings.ts";
import { executorHealth as readExecutorHealth } from "../executor-runtime.ts";
import { sanitizeProgressDetail } from "../progress-detail.ts";
import { buildRunEvidence, type AgentModeEvidence, type RunEvidenceOperation } from "../run-evidence.ts";
import { EXECUTOR_FALLBACK_ORDER, executorName, resolveExecutorId } from "../executors.ts";
import { extractProposedComment, inspectRepository, readPrPreview, validatePullRequestPreview } from "../github.ts";
import { canBlindRetry, classifyFailureClass, decideDisposition } from "../failure-policy.ts";
import type { CommandRunner } from "../github.ts";
import { MemoryService, projectMemoryScope } from "../memory.ts";
import { DEFAULT_LEASE_HEARTBEAT_MS, LeaseError, TaskLeaseService } from "../leases.ts";
import { SandboxService } from "../sandbox.ts";
import { toolApprovalSummary } from "../tool-policy.ts";
import { classifyTool } from "../action-policy.ts";
import { createMcpTools, parseMcpToolName } from "../mcp-tools.ts";
import type { McpServerService } from "../mcp-servers.ts";
import { DEFAULT_RUN_BUDGET, nativePermissionsFor, runNativeTask } from "../native-executor.ts";
import type { EvidenceService } from "../evidence/service.ts";
import type { EffectLevel, PolicyAction } from "../evidence/policy.ts";
import type { DegradationDirective } from "../evidence/cost.ts";
import type { EffectiveHarnessConfig } from "../evidence/variant.ts";
import { ContextBroker } from "../context-broker.ts";
import type { LibraryService } from "../library/service.ts";
import { createLibraryTools } from "../library/tools.ts";
import type { LibraryMcpLaunch } from "../library/mcp-runtime.ts";
import { mcpBridgeLaunch } from "../mcp-bridge-runtime.ts";
import { OntologyService } from "../ontology.ts";
import { createPersonalReadTools } from "../personal-tools.ts";
import { createAgentTool, createSubagentResumeHandler, createSubagentTool, MAX_SUBAGENTS, MAX_TOTAL_SUBAGENTS, type SubagentFinishedInfo } from "../subagents.ts";
import { agentModePrompt, resolveAgentMode, TEAM_AGENT_TYPES, TEAM_RECEIPT_SCHEMA, type AgentModeResolution } from "../agent-mode.ts";
import { teamCapabilityFor } from "../team-capability.ts";
import { createAgentLifecycleTools, SubagentTaskManager } from "../subagent-manager.ts";
import { createJobTools } from "../job-tools.ts";
import { OntologyWriter } from "../ontology-writer.ts";
import { chatModelConfigured, loadModelSettings, type ModelSettings } from "../model-settings.ts";
import { prepareTaskRuntime, type RuntimePreparation } from "../runtime.ts";
import type { HearthService } from "../service.ts";
import { createControlGoalTools } from "../goal-tools.ts";
import type { GoalService } from "../goals.ts";
import { buildPlanningPrompt, type PlanService } from "../plans.ts";
import { buildDeliveryRepairPrompt, buildTaskPrompt, prepareWorkspace, UnsupportedInputError, type PreparedWorkspace, type TaskApprovalKind } from "../workspace.ts";
import { wantsDirectFileRead, wantsPublicWebResearch, wantsScreenshot } from "../task-intent.ts";
import type { WebSearchService } from "../web-search.ts";
import type { SkillService } from "../skills/service.ts";
import { createSkillTools } from "../skill-tools.ts";
import { SqliteOperationLedger } from "../sqlite-operation-ledger.ts";
import { TaskWorktreeService } from "../worktrees.ts";
import { getBackgroundTaskRegistry } from "../background-tasks.ts";
import { evaluateRunRecovery, runChainFor, stableDigest, type RecoveryDecision, type RecoveryReason, type RecoveryView } from "../run-recovery.ts";

import { createExecutorAdapters, type CodexContextItem, type CodexRunner, type DshRunner, type ExecutionOutcome, type ExecutorAdapter, type ExecutorAttemptContext, type NativeRunner } from "../executor-adapter.ts";
export type { CodexRunner, NativeRunner } from "../executor-adapter.ts";
export type ExecutorHealthProvider = (executorId: ExecutorId, settings: ExecutorSettings) => { canRun: boolean; issues: string[] };

interface AttemptResult {
  status: "completed" | "waiting_input" | "waiting_approval" | "waiting_budget" | "paused" | "failed" | "cancelled";
  run: RunRecord;
  executorId: ExecutorId;
  outDir: string;
  error: unknown;
  failure: TaskError | null;
  aborted: boolean;
  leaseLost: boolean;
  cancelled: boolean;
  steered?: boolean;
  queuedFollowUp?: boolean;
}

export interface ResumeOptions {
  /** The user explicitly checked the interrupted workspace/state. */
  acknowledge?: boolean;
  note?: string;
}

export interface RecoveryStatusView {
  kind: "resume" | "reconcile" | "manual";
  autoResume: boolean;
  reasons: RecoveryReason[];
  runId: string;
  checkpointSeq: number | null;
}

export class RecoveryReconcileRequiredError extends Error {
  readonly code = "RECOVERY_NEEDS_RECONCILE";
  readonly reasons: RecoveryReason[];

  constructor(reasons: RecoveryReason[]) {
    const first = reasons.find((reason) => reason.severity === "blocking") ?? reasons[0];
    super(first?.message ?? "运行状态需要人工核对后才能继续");
    this.name = "RecoveryReconcileRequiredError";
    this.reasons = reasons;
  }
}

export interface SchedulerOptions {
  host?: HostKernel;
  service: HearthService;
  repoRoot?: string;
  workspaceRoot?: string;
  artifactBase?: string;
  attachmentRoot?: string;
  codexRunner?: CodexRunner;
  nativeRunner?: NativeRunner;
  deepseekRunner?: DshRunner;
  executorHealth?: ExecutorHealthProvider;
  executorSettingsPath?: string;
  executorSettings?: ExecutorSettings;
  executorSettingsProvider?: (() => ExecutorSettings) | undefined;
  modelSettingsPath?: string;
  modelSettingsForExecutor?: ((executorId: ExecutorId) => ModelSettings | null) | undefined;
  runBudget?: RunBudget;
  approvals?: ApprovalManager;
  leases?: TaskLeaseService;
  delegations?: DelegationService;
  backgroundTools?: BackgroundToolService;
  webSearch?: WebSearchService;
  mcpServers?: McpServerService;
  worktrees?: TaskWorktreeService;
  /** Optional tenant quota ledger. When present scheduler runs acquire/release it. */
  tenants?: TenantRegistry;
  leaseHeartbeatMs?: number;
  githubRun?: CommandRunner | undefined;
  githubCacheRoot?: string | undefined;
  sourceContentRoot?: string | undefined;
  runtimePreparer?: typeof prepareTaskRuntime | undefined;
  context?: ContextService | undefined;
  conversationContext?: ConversationContextService | undefined;
  contextBlobRoot?: string | undefined;
  sandbox?: SandboxService | undefined;
  contextBroker?: ContextBroker | undefined;
  library?: LibraryService | undefined;
  libraryMcp?: LibraryMcpLaunch | undefined;
  skills?: SkillService | undefined;
  ontologyWriter?: OntologyWriter | undefined;
  goals?: GoalService | undefined;
  plans?: PlanService | undefined;
  /** Evidence plane; absent disables cassette recording and manifests. */
  evidence?: EvidenceService | undefined;
  deferStartup?: boolean | undefined;
}

function approvalKindForTask(task: TaskRecord): TaskApprovalKind | null {
  const outputs = task.expectedOutputs ?? [];
  if (outputs.includes("pr-preview.json")) return "github.publish-pr";
  if (outputs.includes("pr-review.md")) return "github.comment";
  return null;
}

function throwExecutionFailure(message: string, failure: AgentFailure | undefined): never {
  const error = new Error(message) as Error & { agentFailure?: AgentFailure };
  if (failure) error.agentFailure = failure;
  throw error;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}
export function hashStable(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const MAX_RUN_CHECKPOINT_FILES = 40;
const MAX_RUN_CHECKPOINT_BYTES = 200 * 1024 * 1024;
const MILESTONE_CHECKPOINT_KINDS = new Set(["compaction", "final", "plan"]);

export function pruneRunCheckpointFiles(directory: string): void {
  const entries = readdirSync(directory)
    .filter((name) => /^\d+-(turn|tool|compaction|final|budget|waiting_input|plan)\.json$/.test(name))
    .map((name) => ({
      name,
      seq: Number(name.slice(0, name.indexOf("-"))),
      kind: name.slice(name.indexOf("-") + 1, -".json".length),
      bytes: statSync(join(directory, name)).size
    }))
    .sort((left, right) => left.seq - right.seq);

  const nonMilestones = entries.filter((entry) => !MILESTONE_CHECKPOINT_KINDS.has(entry.kind));
  const excess = Math.max(0, nonMilestones.length - MAX_RUN_CHECKPOINT_FILES);
  for (const entry of nonMilestones.slice(0, excess)) {
    unlinkSync(join(directory, entry.name));
  }

  let totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0)
    - nonMilestones.slice(0, excess).reduce((sum, entry) => sum + entry.bytes, 0);
  for (const entry of nonMilestones.slice(excess)) {
    if (totalBytes <= MAX_RUN_CHECKPOINT_BYTES) break;
    unlinkSync(join(directory, entry.name));
    totalBytes -= entry.bytes;
  }
  for (const entry of entries.filter((item) => MILESTONE_CHECKPOINT_KINDS.has(item.kind) && item.kind !== "final")) {
    if (totalBytes <= MAX_RUN_CHECKPOINT_BYTES) break;
    unlinkSync(join(directory, entry.name));
    totalBytes -= entry.bytes;
  }

  for (const name of readdirSync(directory)) {
    if (name.endsWith(".tmp")) unlinkSync(join(directory, name));
  }
}

export function digestWorkspace(root: string, limit = 5_000): string {
  const hash = createHash("sha256");
  let count = 0;
  const walk = (directory: string): void => {
    if (count >= limit) return;
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      if (count >= limit) return;
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
        continue;
      }
      const stat = statSync(absolute);
      hash.update(`${relative(root, absolute).replace(/\\/g, "/")}\0${stat.size}\0${stat.mtimeMs}\n`);
      count += 1;
    }
  };
  walk(root);
  return hash.digest("hex");
}

export function policyPermissionMode(mode: ApprovalMode | "read-only" | "guarded" | "workspace" | "full"): "read-only" | "guarded" | "workspace" | "full" {
  return mode === "necessary" ? "guarded" : mode;
}

export function applyDegradationBudget(budget: RunBudget, directive: DegradationDirective): RunBudget {
  if (directive.maxToolCallsPerRun === null) return budget;
  const limit = Math.max(0, directive.maxToolCallsPerRun);
  return {
    ...budget,
    maxToolCalls: budget.maxToolCalls === undefined ? limit : Math.min(budget.maxToolCalls, limit)
  };
}

export function dshApprovalMetadata(request: DshApprovalRequest): Record<string, unknown> {  return {
    provider: "deepseek-harness",
    sessionId: request.sessionId,
    toolName: request.toolName,
    ...(request.callId ? { callId: request.callId } : {}),
    ...(request.reason ? { reason: clipText(request.reason, 2_000) } : {})
  };
}

export function effectForActionClass(actionClass: string): EffectLevel {
  switch (actionClass) {
    case "local_read":
    case "browser_read":
    case "external_read":
    case "host_read":
      return "read";
    case "local_delete":
      return "destructive";
    case "external_write":
    case "skill_install":
      return "external";
    case "local_write":
    case "local_exec":
    case "desktop":
    default:
      return "write";
  }
}

export function policyActionForTool(
  toolName: string,
  classification: { actionClass: string },
  args: unknown
): PolicyAction {
  return {
    tool: toolName,
    args: args ?? null,
    effect: effectForActionClass(classification.actionClass)
  };
}

export function policyActionFromResolved(action: ResolvedAction, toolName: string): PolicyAction {
  const paths = [
    ...action.files.map((file) => file.pathRealPath),
    ...(action.hostFile ? [action.hostFile.pathRealPath] : [])
  ];
  const domains = [
    ...(action.network?.host ? [action.network.host] : []),
    ...(action.browser?.host ? [action.browser.host] : [])
  ];
  const effect: EffectLevel = action.kind === "file_delete" || action.kind === "shell"
    ? (action.kind === "file_delete" || action.sideEffectClass === "local_irreversible" ? "destructive" : "write")
    : action.kind === "network" || action.kind === "mcp" || action.kind === "email" || action.kind === "calendar"
      ? ((action.network?.method ?? "").toUpperCase() === "GET" ? "read" : "external")
      : action.kind === "browser"
        ? (["read", "assert", "screenshot", "open", "navigate", "download"].includes(action.browser?.action ?? "") ? "read" : "external")
        : action.kind === "host_file"
          ? "read"
          : action.kind === "desktop"
            ? "write"
            : "write";
  return {
    tool: toolName,
    args: { actionDigest: action.actionDigest, summary: action.summary, risk: action.risk },
    ...(paths.length > 0 ? { paths } : {}),
    ...(domains.length > 0 ? { domains } : {}),
    effect
  };
}

export function dshToolApprovalSummary(request: DshApprovalRequest): string {
  const reason = request.reason ? `：${clipText(request.reason, 240)}` : "";
  return `DeepSeek Harness 请求执行工具 ${request.toolName}${reason}`;
}

export function approvalArguments(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length <= 16_000) return JSON.parse(serialized) as unknown;
    return { truncated: true, preview: serialized.slice(0, 16_000) };
  } catch {
    return { truncated: true, preview: String(value).slice(0, 16_000) };
  }
}

export function errorCode(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export function resolveToolAction(input: {
  toolName: string;
  argumentsValue: unknown;
  mcpArgumentsValue?: unknown;
  summary: string;
  workspaceRoot: string;
  permissionMode: PermissionMode;
  context: "interactive" | "scheduled";
  browserUrl?: string | null;
  browserElementName?: string | null;
}): ResolvedAction | null {
  const args = input.argumentsValue && typeof input.argumentsValue === "object"
    ? input.argumentsValue as Record<string, unknown>
    : {};
  const permissionMode = input.permissionMode;
  let proposal: ActionProposal | null = null;
  const mcp = parseMcpToolName(input.toolName);
  if (mcp) {
    proposal = {
      kind: "mcp",
      summary: input.summary,
      mcp: {
        ...mcp,
        argumentsDigest: actionDigest(input.mcpArgumentsValue ?? input.argumentsValue)
      }
    };
  } else if (input.toolName === "shell" && typeof args.command === "string" && args.command.trim()) {
    const windows = process.platform === "win32";
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    proposal = {
      kind: "shell",
      summary: input.summary,
      command: {
        executable: windows ? (existsSync(powershell) ? powershell : "powershell.exe") : "sh",
        argv: windows ? ["-NoProfile", "-NonInteractive", "-Command", args.command] : ["-c", args.command],
        cwd: input.workspaceRoot,
        shell: windows ? "powershell" : "sh"
      }
    };
  } else if (input.toolName === "write_file" || input.toolName === "write_spreadsheet" || input.toolName === "write_document" || input.toolName === "edit_file") {
    const path = typeof args.path === "string" ? args.path : typeof args.fileName === "string" ? args.fileName : null;
    if (path) {
      const absolute = isAbsolute(path) ? resolve(path) : resolve(input.workspaceRoot, path);
      proposal = {
        kind: "file_write",
        summary: input.summary,
        files: [{ path: absolute, mode: existsSync(absolute) ? "replace" : "create" }]
      };
    }
  } else if (input.toolName === "apply_patch" && typeof args.patch === "string") {
    const files = patchFileTargets(args.patch, input.workspaceRoot);
    if (files.length > 0) {
      proposal = {
        kind: "file_write",
        summary: input.summary,
        files,
        targetRevision: `patch-sha256:${createHash("sha256").update(args.patch).digest("hex")}`
      };
    }
  } else if (input.toolName === "read_desktop_file") {
    const path = typeof args.path === "string" && args.path.trim() ? args.path : null;
    if (path) {
      proposal = {
        kind: "host_file",
        summary: input.summary,
        hostFile: { path: resolveDesktopFilePath(path), mode: "read" }
      };
    }
  } else if (input.toolName.startsWith("browser_") && input.toolName !== "browser_read" && input.toolName !== "browser_screenshot" && input.toolName !== "browser_assert") {
    const url = typeof args.url === "string" && args.url.trim()
      ? args.url.trim()
      : input.browserUrl ?? "";
    if (url) {
      proposal = {
        kind: "browser",
        summary: input.summary,
        browser: {
          url,
          action: input.toolName.slice("browser_".length),
          ...(typeof args.tabId === "string" ? { tabId: args.tabId } : {}),
          ...(typeof args.ref === "string" ? { elementRef: args.ref } : {}),
          ...(input.browserElementName ? { elementName: input.browserElementName } : {}),
          ...(typeof args.key === "string" ? { key: args.key } : {}),
          ...(typeof args.text === "string" ? { inputDigest: actionDigest(args.text) } : {}),
          ...(typeof args.pageDigest === "string" ? { pageDigest: args.pageDigest } : {})
        }
      };
    }
  } else if (input.toolName === "fetch_url" && typeof args.url === "string") {
    try {
      const url = new URL(args.url);
      proposal = {
        kind: "network",
        summary: input.summary,
        network: {
          host: url.hostname,
          ...(url.port ? { port: Number(url.port) } : {}),
          method: "GET"
        }
      };
    } catch {
      proposal = null;
    }
  } else if (input.toolName === "capture_screen") {
    const path = typeof args.path === "string" ? args.path : "desktop.png";
    const absolute = isAbsolute(path) ? resolve(path) : resolve(input.workspaceRoot, path);
    proposal = {
      kind: "desktop",
      summary: input.summary,
      files: [{ path: absolute, mode: existsSync(absolute) ? "replace" : "create" }]
    };
  }
  if (!proposal) return null;
  return resolveAction({
    proposal,
    permissionMode,
    context: input.context,
    sessionRoot: input.workspaceRoot
  });
}

export function patchFileTargets(patch: string, workspaceRoot: string): ActionFileTarget[] {
  const files = new Map<string, ActionFileTarget>();
  for (const line of patch.split(/\r?\n/)) {
    const match = /^\*\*\* (Update File|Add File|Delete File):\s*(.+?)\s*$/.exec(line);
    if (!match) continue;
    const rawPath = match[2];
    if (!rawPath) continue;
    const absolute = isAbsolute(rawPath) ? resolve(rawPath) : resolve(workspaceRoot, rawPath);
    if (match[1] === "Delete File" && !existsSync(absolute)) continue;
    const mode = match[1] === "Add File" ? "create" : match[1] === "Delete File" ? "delete" : "replace";
    files.set(absolute, { path: absolute, mode });
  }
  return [...files.values()];
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function expectedOutputsForTask(task: TaskRecord): string[] {
  if (wantsDirectFileRead(task.goal) && !(task.expectedOutputs ?? []).some((output) => output !== "result.md")) return [];
  const declared = task.expectedOutputs?.length ? task.expectedOutputs : ["result.md"];
  const hasImage = declared.some((output) => /\.(png|jpe?g|webp)$/i.test(output));
  if (!hasImage && wantsScreenshot(task.title + " " + task.goal)) return ["desktop.png"];
  return declared;
}
export function isTerminalStatus(status: TaskRecord["status"] | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled" || status === "recoverable";
}

export function clipText(text: string, max: number): string {
  const normalized = text.trim();
  return normalized.length > max ? `${normalized.slice(0, max)}��` : normalized;
}

export function safeStringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function budgetDimensionLabel(dimension: BudgetDimension): string {
  if (dimension === "turns") return "轮次";
  if (dimension === "toolCalls") return "工具调用";
  if (dimension === "tokens") return "Token";
  return "执行时长";
}

export function formatBudgetValue(dimension: BudgetDimension, value: number): string {
  if (dimension === "duration") return `${Math.round(value / 1000)} 秒`;
  return new Intl.NumberFormat("zh-CN").format(Math.max(0, Math.round(value)));
}

/**
 * A retry inherits published files but not the previous run's bookkeeping.
 * Journals, checkpoints and caches would otherwise grow exponentially per
 * attempt, while tool outputs referenced by a snapshot stay readable.
 */
export function inheritPreviousOutput(previousOutDir: string, outDir: string, checkpointBody: unknown): void {
  cpSync(previousOutDir, outDir, {
    recursive: true,
    force: true,
    filter: (source) => {
      const first = relative(previousOutDir, source).split(/[\\/]/)[0];
      return first !== ".hearth";
    }
  });
  const references = new Set<string>();
  for (const match of JSON.stringify(checkpointBody ?? {}).matchAll(/\.hearth[\\/]+tool-results[\\/]+([a-f0-9]{16}\.txt)/g)) {
    if (match[1]) references.add(match[1]);
  }
  if (references.size === 0) return;
  const directory = join(outDir, ".hearth", "tool-results");
  mkdirSync(directory, { recursive: true });
  for (const name of references) {
    const source = join(previousOutDir, ".hearth", "tool-results", name);
    if (existsSync(source)) cpSync(source, join(directory, name), { force: true });
  }
}

