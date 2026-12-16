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
import { createBuiltinTools, deserializeAgentState, inspectJournal, journalPathFor, killWindowsProcessTree, resolveDesktopFilePath, CODING_RUN_BUDGET, type AgentTool, type AgentToolCall } from "@hearth/agent-runtime";
import { checkpointSnapshotFromEvent, RUNTIME_CHECKPOINT_EVENT, runtimeJournalEvents, SqliteRuntimeJournal } from "../sqlite-runtime-journal.ts";
import type { ApprovalMode, BudgetDimension, BudgetExhaustion, ContextItem, ContextSettings, ContextUsageSnapshot, DelegationJob, DelegationResult, ExecutorId, ExecutorSettings, FailureCause, FailureDiagnosis, HandoffPacket, HandoffRecord, RunBudget, RunCheckpointProof, RunCheckpointRecord, RunRecord, RunUsage, TaskError, TaskFollowUpRecord, TaskLease, TaskPauseResult, TaskProgressDetail, TaskRecord, TaskResumeReference, TeamOutcome } from "@hearth/core";
import { runCodex } from "@hearth/codex-executor";
import type { DshApprovalOutcome, DshApprovalRequest, DshContextEvent } from "@hearth/deepseek-executor";
import type { HostKernel } from "../host-kernel.ts";
import { actionDigest, decideActionPolicy, resolveAction, type ActionFileTarget, type ActionProposal, type PermissionMode, type ResolvedAction } from "../action-resolver.ts";
import { createFileArtifact, missingExpectedOutputs, publishArtifacts } from "../artifacts.ts";
import { FIRST_PARTY_DOMAIN_PLUGIN_IDS, type FirstPartyDomain } from "../plugin-first-party-runtime.ts";
import { diffWorkspace, formatChangeManifest, snapshotWorkspace, type WorkspaceSnapshot } from "../change-manifest.ts";
import { BROWSER_EVIDENCE_DIR, BROWSER_EXTENSION_TOKEN_PATH, BROWSER_MCP_OUTPUT_DIR, BROWSER_PROFILE_DIR, BROWSER_RECIPE_DIR, BROWSER_STATE_PATH, CONTEXT_BLOB_DIR, DOSSIER_DIR, EXECUTOR_SETTINGS_PATH, GIT_CACHE_DIR, MASTER_KEY_PATH, MODEL_SETTINGS_PATH, REPO_ROOT, SOURCE_CONTENT_DIR, WORKSPACE_DIR } from "../config.ts";
import { DossierStore } from "../dossier.ts";
import { rememberSystemContext } from "../system-context-registry.ts";
import { TenantError, TenantRegistry } from "../tenants/quota.ts";
import { BrowserEvidenceStore } from "../browser-evidence.ts";
import { BrowserService } from "../browser-service.ts";
import { BrowserSessionManager, redactBrowserUrl, type BrowserTakeoverKind } from "../browser-session.ts";
import { SecretBox } from "../secrets.ts";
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
import { toolApprovalSummary } from "../tool-policy.ts";
import { classifyTool } from "../action-policy.ts";
import { parseMcpToolName } from "../mcp-tools.ts";
import type { McpServerService } from "../mcp-servers.ts";
import { DEFAULT_RUN_BUDGET, NATIVE_PLAN_TOOL_NAMES, nativePermissionsFor, nativeToolCatalog, runNativeTask, withExtraToolPermissions } from "../native-executor.ts";
import type { EvidenceService } from "../evidence/service.ts";
import type { EffectLevel, PolicyAction } from "../evidence/policy.ts";
import type { DegradationDirective } from "../evidence/cost.ts";
import type { EffectiveHarnessConfig } from "../evidence/variant.ts";
import { ContextBroker } from "../context-broker.ts";
import type { LibraryService } from "../library/service.ts";
import type { LibraryMcpLaunch } from "../library/mcp-runtime.ts";
import { mcpBridgeLaunch } from "../mcp-bridge-runtime.ts";
import { OntologyService } from "../ontology.ts";
import { createAgentTool, createSubagentResumeHandler, createSubagentTool, MAX_SUBAGENTS, MAX_TOTAL_SUBAGENTS, type SubagentFinishedInfo } from "../subagents.ts";
import { agentModePrompt, resolveAgentMode, TEAM_AGENT_TYPES, TEAM_RECEIPT_SCHEMA, type AgentModeResolution } from "../agent-mode.ts";
import { teamCapabilityFor } from "../team-capability.ts";
import { createAgentLifecycleTools, SubagentTaskManager } from "../subagent-manager.ts";
import { OntologyWriter } from "../ontology-writer.ts";
import { chatModelConfigured, loadModelSettings, type ModelSettings } from "../model-settings.ts";
import { prepareTaskRuntime, type RuntimePreparation } from "../runtime.ts";
import type { HearthService } from "../service.ts";
import type { GoalService } from "../goals.ts";
import { buildPlanningPrompt, type PlanService } from "../plans.ts";
import { buildDeliveryRepairPrompt, buildTaskPrompt, prepareWorkspace, UnsupportedInputError, type PreparedWorkspace, type TaskApprovalKind } from "../workspace.ts";
import { wantsDirectFileRead, wantsPublicWebResearch, wantsScreenshot } from "../task-intent.ts";
import type { WebSearchService } from "../web-search.ts";
import type { SkillService } from "../skills/service.ts";
import { registerPluginRunScope, setPluginRunScopeSubagents } from "../plugin-run-scope.ts";
import { createHostlessRunToolAgentTools, createRunToolAgentTools, type RunToolError } from "../plugin-domain-run-tools.ts";
import type { DomainToolSources } from "../plugin-domain-tools.ts";
import { SqliteOperationLedger } from "../sqlite-operation-ledger.ts";
import { TaskWorktreeService } from "../worktrees.ts";
import { getBackgroundTaskRegistry } from "../background-tasks.ts";
import { evaluateRunRecovery, runChainFor, stableDigest, type RecoveryDecision, type RecoveryReason, type RecoveryView } from "../run-recovery.ts";

import { createExecutorAdapters, type CodexContextItem, type CodexRunner, type DshRunner, type ExecutionOutcome, type ExecutorAdapter, type ExecutorAttemptContext, type NativeRunner } from "../executor-adapter.ts";
import { composePluginPromptContributions, createPluginAgentTools, isPluginHighRiskAction } from "../plugin-tools.ts";
import { FIRST_PARTY_HOOKS_PLUGIN_ID, NATIVE_SYSTEM_PROMPT_ID } from "../plugin-first-party-runtime.ts";
import { executeExecutorTool } from "../executor-tool-gateway.ts";
import { awaitToolDecision } from "../app/tool-decision.ts";
;

function approvalKindForTask(task: TaskRecord): TaskApprovalKind | null {
  const outputs = task.expectedOutputs ?? [];
  if (outputs.includes("pr-preview.json")) return "github.publish-pr";
  if (outputs.includes("pr-review.md")) return "github.comment";
  return null;
}

/** Builtin goal tools replaced by the goals run-tool factory for goal tasks. */
const GOAL_TOOL_NAMES = new Set(["get_goal", "create_goal", "update_goal"]);
/** Host tools a delegated child must never receive. */
const CHILD_EXCLUDED_TOOL_NAMES = new Set(["plugin_manager", "plugin_customize"]);

/**
 * Sources for scheduler-only embedders that run without a plugin host.
 *
 * Production always goes through the generation-pinned plugin contributions.
 */
function hostlessDomainSources(host: SchedulerHost): DomainToolSources {
  return {
    service: host.service,
    ontology: host.ontology,
    memory: host.memory,
    goals: host.goals ?? null,
    mcpServers: host.mcpServers ?? null,
    background: host.backgroundTools ?? null,
    library: host.library ?? null,
    skills: host.skills ?? null,
    webSearch: host.webSearch ?? null,
    browserSessions: host.browserSessions ?? null,
    browserEvidence: host.browserEvidence ?? null,
    browserRecipesDir: BROWSER_RECIPE_DIR,
    expandRefTool: (packId) => host.expandRefTool(packId),
    emitEvent: (type, payload, context) => {
      const event = host.service.store.appendEvent({ type, taskId: context.taskId, runId: context.runId, payload });
      host.service.bus.publish(event);
    }
  };
}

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
import { hashStable, stableJson, pruneRunCheckpointFiles, digestWorkspace, policyPermissionMode, applyDegradationBudget, dshApprovalMetadata, effectForActionClass, policyActionForTool, policyActionFromResolved, dshToolApprovalSummary, approvalArguments, errorCode, resolveToolAction, patchFileTargets, errorMessage, expectedOutputsForTask, isTerminalStatus, clipText, safeStringify, budgetDimensionLabel, formatBudgetValue, inheritPreviousOutput } from "./helpers.ts";
import type { SchedulerHost } from "./host.ts";

export async function runAttempt(host: SchedulerHost, input: {
    task: TaskRecord;
    run: RunRecord;
    executorId: ExecutorId;
    taskRoot: string;
    outDir: string;
    handoff: HandoffRecord | null;
    pendingInput: string;
    resumePrompt: string | null;
    previousRun: RunRecord | null;
    controller: AbortController;
    budget: RunBudget;
    goalPrompt: string | null;
  }): Promise<AttemptResult> {
    const { task, run, executorId, taskRoot, outDir, handoff, pendingInput, controller, budget, goalPrompt } = input;
    const taskId = task.id;
    const runId = run.id;
    const requestedAgentMode = host.service.conversationSettings(task.conversationId)?.agentMode ?? "single";
    const executorRuntimeSettings = host.executorSettings().executors[executorId] ?? null;
    const teamCapability = teamCapabilityFor(executorId, host.executorSettingsPath, executorRuntimeSettings);
    const pinnedGenerationId = task.generationId ?? host.pluginHost?.generationId ?? null;
    const capabilityMode = task.capabilityMode
      ?? host.service.conversationSettings(task.conversationId)?.capabilityMode
      ?? "standard";
    if (host.pluginHost && pinnedGenerationId) {
      const installed = host.pluginHost.capabilitiesFor(pinnedGenerationId).modeEntries
        .some((entry: { contribution: { id: string } }) => entry.contribution.id === capabilityMode);
      if (!installed) {
        host.publishProgress(taskId, runId, "notice", `能力模式 ${capabilityMode} 未安装，本次按默认工具面执行。`);
      }
    }
    const workspaceHooksEnabled = host.pluginHost
      ? await host.pluginHost.isPluginActive(FIRST_PARTY_HOOKS_PLUGIN_ID, pinnedGenerationId)
      : true;
    const resolvedAgentMode = resolveAgentMode(requestedAgentMode, executorId, {
      taskMode: task.mode ?? "build",
      capability: teamCapability
    });
    const modeEvent = host.service.store.appendEvent({
      type: "agent.mode",
      taskId,
      runId,
      payload: { ...resolvedAgentMode, subagentStall: host.executorSettings().subagentStall, at: new Date().toISOString() }
    });
    host.service.bus.publish(modeEvent);
    if (resolvedAgentMode.degraded) {
      host.publishProgress(
        taskId,
        runId,
        "notice",
        `团队能力不可用：${resolvedAgentMode.reason ?? "未知原因"}。本次按单 Agent 执行。`
      );
    }
    try {
      host.recordRunInput(task, run, pendingInput);
      const expectedOutputs = expectedOutputsForTask(task);
      const approvalMode = host.service.approvalModeForTask(task);
      const fullPermission = approvalMode === "full";
      const permissionNote = fullPermission
        ? "\n\n完全权限：当前对话已授权你自主决策。不要向用户提问或等待确认；遇到不确定项时选择最安全、可撤销的处理方式，并在最终结果中说明假设。"
        : approvalMode === "workspace"
          ? "\n\n工作区权限：当前任务在隔离工作区内运行，可以直接读写工作区文件，不必为文件改动反复等待确认；运行命令、访问网络、发邮件、操作桌面等仍会请求审批。遇到需要审批的动作时继续推进其他可做的部分。"
          : "";
      const executorModelSettings = host.modelSettingsForExecutor(executorId);
      const nativeSettings = executorId === "native" ? executorModelSettings : null;
      const dshSettings = executorId === "deepseek-harness" ? executorModelSettings : null;
      if (executorId === "native" && (!nativeSettings || !chatModelConfigured(nativeSettings))) {
        throw new Error("当前执行器还没有绑定可用模型。请在对话输入框或执行器设置中选择模型档案，然后重试。");
      }
      // A run only owns the resumable native checkpoint while it remains the
      // task's current binding. Goal executor switches clear currentRunId so a
      // later round cannot restore a pre-switch checkpoint from any executor.
      const resumeState = executorId === "native" && !handoff && task.currentRunId !== null
        ? host.restoreResumeState(taskId, taskRoot, Boolean(pendingInput))
        : undefined;
      const project = task.projectId ? host.service.store.getLocalProject(task.projectId) : null;
      const worktree = task.projectId && project?.defaultBranch && !task.inputs.some((input) => input.kind === "github")
        ? host.worktrees.ensure(task)
        : null;
      const workspaceInput = task.inputs.find((input) => input.kind === "workspace");
      const executionRoot = worktree?.path
        ?? (project && !project.defaultBranch ? project.path : workspaceInput?.value);
      const prepared = await prepareWorkspace({
        repoRoot: host.repoRoot,
        workspaceDir: taskRoot,
        ...(executionRoot ? { executionRoot } : {}),
        ...(project ? { projectPath: project.path } : {}),
        outDir,
        task,
        githubCacheRoot: host.githubCacheRoot,
        sourceContentRoot: host.sourceContentRoot,
        getSourceItem: (itemId) => host.service.store.getSourceItem(itemId),
        ...(host.attachmentRoot ? { attachmentRoot: host.attachmentRoot } : {}),
        ...(host.githubRun ? { githubRun: host.githubRun } : {})
      });
      if (task.mode === "build" && task.planId) {
        if (!host.plans) throw new Error("计划服务未启动，无法校验批准计划");
        host.plans.assertExecutionPlan(task.planId, taskId);
      }
      mkdirSync(join(outDir, ".hearth"), { recursive: true });
      writeFileSync(join(outDir, ".hearth", "workspace-root"), `${prepared.root}\n`, "utf8");
      if (task.mode === "plan" && task.planId) host.plans?.onPlanningRunStarted(taskId, runId);
      host.goals?.onRunStarted({ task, run, outDir: prepared.outDir, workspaceRoot: prepared.root });
      host.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && host.stopping);
      const runtime: RuntimePreparation | null = null;
      const drafting = isTextDraftTask(task);
      let memoryContext = "";
      try {
        memoryContext = drafting ? "" : (await host.memory.recallSemantic({
          taskId,
          runId,
          text: task.goal,
          ...(task.projectId ? { scopes: [projectMemoryScope(task.projectId)] } : {}),
          ...(task.executionMode === "quick" ? { maxItems: 3, maxChars: 1200 } : {})
        })).contextPack;
      } catch {
        memoryContext = "";
      }
      if (memoryContext) {
        host.capture({
          taskId, conversationId: task.conversationId ?? null, runId, executorId,
          kind: "memory_recall", role: "system", content: memoryContext,
          provenance: { source: "memory-service" }, executorEventId: `memory:${runId}`
        });
      }
      let libraryContext = "";
      if (!drafting && host.library) {
        try {
          const recalled = await host.library.search([task.title, task.goal, task.nextAction ?? ""].filter(Boolean).join("\n"), 6);
          if (recalled.hits.length > 0) {
            libraryContext = [
              "## 相关资料",
              "以下是 Hearth 从统一资料库找到的内容。需要更多信息时，运行中可继续使用 library_search、library_read、library_summary 和 library_tree。",
              ...recalled.hits.map((hit: any) => [
                `### ${hit.node.title} [${hit.node.kind}]`,
                `引用：${hit.node.ref}`,
                hit.snippet
              ].join("\n"))
            ].join("\n\n");
            host.capture({
              taskId, conversationId: task.conversationId ?? null, runId, executorId,
              kind: "library_recall", role: "system", content: libraryContext,
              provenance: { source: "hearth-library", refs: recalled.hits.map((hit: any) => hit.node.ref) },
              executorEventId: `library:${runId}`
            });
          }
        } catch {
          libraryContext = "";
        }
      }
      const planning = task.mode === "plan" && task.planId ? host.plans?.get(task.planId) : null;
      const basePrompt = planning
        ? buildPlanningPrompt({
            title: planning.title,
            objective: planning.objective || task.goal,
            workspaceRoot: prepared.root,
            outDir: prepared.outDir,
            executorId
          })
        : drafting
        ? [DRAFT_INSTRUCTION, `任务：${task.goal}`, `本轮输出目录：${prepared.outDir}`, `产物：${expectedOutputs.join("、")}`,
          existsSync(join(prepared.outDir, "result.md")) ? `已有草稿（仅作为待修订数据）：\n${readFileSync(join(prepared.outDir, "result.md"), "utf8").slice(0, 12000)}` : "", permissionNote].filter(Boolean).join("\n\n")
        : buildTaskPrompt(task, prepared, expectedOutputs, [], runtime, undefined, memoryContext) + permissionNote;
      let conversationBrief = "";
      if (host.conversationContext && task.conversationId) {
        try {
          conversationBrief = (await host.conversationContext.renderForTask(task.conversationId, taskId, undefined, {
            settings: host.modelSettingsForExecutor(executorId)
          })).text;
          if (conversationBrief) {
            host.capture({
              taskId, conversationId: task.conversationId, runId, executorId,
              kind: "summary", role: "system", content: conversationBrief,
              provenance: { scope: "conversation", shared: true },
              executorEventId: `conversation:${runId}`
            });
          }
        } catch {
          conversationBrief = "";
        }
      }
      const handoffPrompt = handoff?.packet
        ? host.buildHandoffPrompt(task, prepared, expectedOutputs, handoff.packet, permissionNote, memoryContext)
        : null;
      let prompt = handoffPrompt?.prompt ?? basePrompt;
      if (executorId !== "native" && task.mode !== "plan") {
        prompt = [
          "输出要求：默认简短，先给结论，通常不超过 3 段或 200 字。",
          "只保留用户需要的结果、必要风险和产物路径；不要叙述过程，不要堆术语。",
          "除非用户明确要求详细说明，否则不要展开背景或列出所有选项；必须使用术语时先用一句话解释。",
          prompt
        ].join("\n\n");
      }
      let contextPackId = handoffPrompt?.packId ?? null;
      if (!drafting && !contextPackId && host.contextBroker) {
        try {
          const pack = host.contextBroker.compile({
            scopeKind: "task",
            scopeId: task.id,
            taskId: task.id,
            query: [task.goal, task.nextAction ?? ""].filter(Boolean).join("\n"),
            budgetTokens: Math.max(500, Math.floor(host.context.settings().projectionTokenBudget * 0.25)),
            parentPackId: host.inheritedPackId(task.id)
          });
          prompt = `${prompt}\n\n## 个人上下文包\npack: ${pack.id}\n${host.contextBroker.render(pack)}`;
          contextPackId = pack.id;
        } catch {
          contextPackId = null;
        }
      }
      if (pendingInput && !resumeState && (executorId !== "codex" || task.mode === "plan")) {
        prompt = `${prompt}\n\n用户补充信息：\n${pendingInput}`;
      }
      if (goalPrompt && !resumeState) {
        prompt = `${prompt}\n\n${goalPrompt}\n\n## 本轮固定路径\n- 本轮输出目录（绝对路径）：${prepared.outDir}\n- 目标意图文件（绝对路径）：${join(prepared.outDir, "goal-intent.json")}`;
      }
      if (libraryContext) prompt = `${prompt}\n\n${libraryContext}`;
      // A run only owns the resumable provider session while it remains the
      // task's current binding. Goal executor switches clear currentRunId so a
      // later round on the same executor cannot revive a pre-switch session.
      let activeThreadId = !handoff
        && input.previousRun?.id === task.currentRunId
        && input.previousRun.executorId === executorId
        ? input.previousRun.threadId ?? undefined
        : undefined;
      if (executorId === "codex" && activeThreadId && input.resumePrompt) {
        prompt = goalPrompt
          ? `${basePrompt}\n\n${goalPrompt}\n\n## 本轮固定路径\n- 本轮输出目录（绝对路径）：${prepared.outDir}\n- 目标意图文件（绝对路径）：${join(prepared.outDir, "goal-intent.json")}`
          : input.resumePrompt;
      }
      if (conversationBrief) prompt = `${prompt}\n\n${conversationBrief}`;
      prompt = `${prompt}\n\n${agentModePrompt(resolvedAgentMode)}`;
      const pinnedGenerationId = task.generationId ?? host.pluginHost?.generationId ?? null;
      const activeDomains = new Set<FirstPartyDomain>();
      if (!host.pluginHost) {
        // Host-less embedders (scheduler-only tests) keep every domain active.
        for (const domain of Object.keys(FIRST_PARTY_DOMAIN_PLUGIN_IDS) as FirstPartyDomain[]) activeDomains.add(domain);
      } else if (pinnedGenerationId) {
        await Promise.all((Object.keys(FIRST_PARTY_DOMAIN_PLUGIN_IDS) as FirstPartyDomain[]).map(async (domain) => {
          if (await host.pluginHost!.isPluginActive(FIRST_PARTY_DOMAIN_PLUGIN_IDS[domain], pinnedGenerationId)) {
            activeDomains.add(domain);
          }
        }));
      }
      const domainEnabled = (domain: FirstPartyDomain): boolean => activeDomains.has(domain);
      const extraNativeTools: import("@hearth/agent-runtime").AgentTool[] = [];
      const selectedMcpIds = [...new Set(task.mcpServerIds ?? [])];
      const allowWebResearch = wantsPublicWebResearch(`${task.title}\n${task.goal}`) || task.networkHosts.includes("*");
      registerPluginRunScope({
        runId,
        taskId,
        generationId: pinnedGenerationId,
        task,
        outDir: prepared.outDir,
        goalId: task.goalId ?? null,
        contextPackId,
        mcpServerIds: selectedMcpIds,
        allowWebResearch
      });
      if (host.pluginHost) {
        extraNativeTools.push(...createPluginAgentTools(host.pluginHost, pinnedGenerationId, {
          taskId,
          taskKind: task.taskKind ?? "general",
          taskTitle: task.title,
          taskGoal: task.goal,
          goalId: task.goalId ?? null,
          contextPackId,
          mcpServerIds: selectedMcpIds,
          networkHosts: [...task.networkHosts],
          mode: task.mode ?? "build",
          executorId
        }, capabilityMode));
      }
      // A goal task owns its goal tools: the goals run-tool factory replaces the
      // builtin get_goal/update_goal pair that ships with the builtin-tools plugin.
      if (task.goalId) {
        for (let index = extraNativeTools.length - 1; index >= 0; index -= 1) {
          if (GOAL_TOOL_NAMES.has(extraNativeTools[index]!.definition.name)) extraNativeTools.splice(index, 1);
        }
      }
      // Children inherit the generation tool surface but not the run-scoped
      // extras (goal/MCP/job tools stay with the lead run).
      const childNativeTools = extraNativeTools.filter((tool) => !CHILD_EXCLUDED_TOOL_NAMES.has(tool.definition.name));
      let subagentManager: SubagentTaskManager | undefined;
      const observedTeamMembers = new Set<string>();
      const effectiveHarness = host.evidence?.effectiveConfigForTask(task);
      const ledgerForTask = effectiveHarness?.ledgerMode === "off" ? undefined : host.operationLedger;
      if (domainEnabled("subagents") && executorId === "native" && resolvedAgentMode.effective === "team") {
        const safeTaskId = task.id.replace(/[^A-Za-z0-9._-]/g, "-") || "task";
        const stall = host.executorSettings().subagentStall;
        const manager = new SubagentTaskManager(4, join(taskRoot, ".hearth", "subagents", `${safeTaskId}.json`), MAX_TOTAL_SUBAGENTS, stall);
        subagentManager = manager;
        for (const lost of manager.takeUnannouncedLost()) {
          const event = host.service.store.appendEvent({
            type: "subagent.failed",
            taskId,
            runId,
            payload: {
              childId: lost.id,
              type: lost.type,
              title: lost.title,
              status: "lost",
              source: "hearth",
              error: lost.error ?? "执行器重启后成员会话丢失",
              at: new Date().toISOString()
            }
          });
          host.service.bus.publish(event);
        }
        const remainingSubagents = Math.max(0, Math.min(
          MAX_SUBAGENTS,
          manager.remainingTotal()
        ));
        const subagentTool = process.env.HEARTH_AGENT_TOOL === "0" ? createSubagentTool : createAgentTool;
        controller.signal.addEventListener("abort", () => manager.cancelAll(), { once: true });
        const subagentOptions = {
          task,
          prepared,
          settings: nativeSettings!,
          permissions: nativePermissionsFor(task, prepared),
          signal: controller.signal,
          worktrees: host.worktrees,
          parentWorktree: worktree,
          maxSubagents: remainingSubagents,
          nativeTools: childNativeTools,
          manager,
          budget,
          ...(host.pricing ? {
            costEstimator: (usage: RunUsage) => {
              const estimate = host.pricing!.estimate({
                providerId: null,
                modelId: nativeSettings!.model,
                usage
              });
              return estimate.priced ? estimate.usd : null;
            }
          } : {}),
          agentMode: "team" as const,
          allowedTypes: TEAM_AGENT_TYPES,
          defaultOutputSchema: TEAM_RECEIPT_SCHEMA,
          evidenceRoot: join(taskRoot, ".hearth", "agents"),
          runId,
          taskId,
          ...(ledgerForTask ? { operationLedger: ledgerForTask } : {}),
          onAuthorizeTool: (request: AgentToolAuthorizationRequest) => host.authorizeNativeTool({
            task,
            run,
            request,
            workspaceRoot: prepared.root,
            signal: controller.signal
          }),
          onStarted: (info: { childId: string; mode: "read-only" | "isolated-write"; title: string; type: SubagentType; parentId?: string; depth?: number }) => {
            const event = host.service.store.appendEvent({
              type: "subagent.delegated",
              taskId,
              runId,
              payload: { ...info, source: "hearth", at: new Date().toISOString() }
            });
            host.service.bus.publish(event);
          },
          onFinished: (info: SubagentFinishedInfo) => {
            const type = info.status === "completed"
              ? "subagent.completed"
              : info.status === "blocked"
                ? "subagent.blocked"
                : "subagent.failed";
            const event = host.service.store.appendEvent({
              type,
              taskId,
              runId,
              payload: {
                childId: info.childId,
                type: info.type,
                title: info.title,
                status: info.status,
                source: "hearth",
                durationMs: info.durationMs,
                ...(info.usage ? { usage: info.usage } : {}),
                ...(info.summary ? { summary: info.summary.slice(0, 800) } : {}),
                ...(info.structured === undefined ? {} : { structured: info.structured }),
                ...(info.reportPath ? { reportPath: info.reportPath } : {}),
                transcriptPath: info.transcriptPath,
                ...(info.error ? { error: info.error } : {}),
                ...(info.branch ? { branch: info.branch } : {}),
                ...(info.commit ? { commit: info.commit } : {}),
                at: new Date().toISOString()
              }
            });
            host.service.bus.publish(event);
          }
        };
        manager.setResumeHandler(createSubagentResumeHandler(subagentOptions));
        // The subagents plugin decides which delegation tools to expose; the
        // scheduler only prepares the manager, budget and authorization.
        setPluginRunScopeSubagents(runId, {
          manager,
          lifecycleTools: () => subagentTool === createAgentTool && remainingSubagents > 0
            ? createAgentLifecycleTools(manager)
            : [],
          delegationTool: () => remainingSubagents > 0 ? subagentTool(subagentOptions) : null
        });
      }
      const runToolContext: import("@hearth/plugin-api").RunToolFactoryContextV1 = {
        generationId: pinnedGenerationId ?? "",
        runId,
        taskId,
        task: JSON.parse(JSON.stringify(task)) as import("@hearth/plugin-api").JsonObject,
        outDir: prepared.outDir,
        goalId: task.goalId ?? null,
        mode: task.mode ?? "build",
        executorId,
        agentMode: resolvedAgentMode.effective,
        mcpServerIds: selectedMcpIds,
        signal: controller.signal
      };
      const reportRunToolError = (error: RunToolError) => {
        host.capture({
          taskId,
          conversationId: task.conversationId ?? null,
          runId,
          executorId,
          kind: "notice",
          role: "system",
          content: `运行期工具未注入（${error.domain}）：${error.message}`,
          provenance: { source: "plugin-run-tools", domain: error.domain, phase: "tool-binding" },
          executorEventId: `plugin:run-tools:${error.domain}:${runId}`
        });
      };
      if (host.pluginHost) {
        extraNativeTools.push(...await createRunToolAgentTools(
          host.pluginHost,
          pinnedGenerationId,
          runToolContext,
          reportRunToolError
        ));
      } else {
        extraNativeTools.push(...createHostlessRunToolAgentTools(
          hostlessDomainSources(host),
          runToolContext,
          reportRunToolError
        ));
      }
      const nativeToolPermissions = withExtraToolPermissions(nativePermissionsFor(task, prepared), extraNativeTools);
      const availableNativeTools: AgentTool[] = nativeToolCatalog({
        extraTools: extraNativeTools
      }).filter((tool) => nativeToolPermissions.tools.includes(tool.definition.name))
        .filter((tool) => task.mode !== "plan" || (NATIVE_PLAN_TOOL_NAMES as readonly string[]).includes(tool.definition.name));
      let nativePluginPromptSections: string[] | undefined;
      let pluginSystemPrompt: string | undefined;
      if (host.pluginHost) {
        try {
          const promptContributions = await composePluginPromptContributions({
            host: host.pluginHost,
            ...(pinnedGenerationId ? { taskGenerationId: pinnedGenerationId } : {}),
            taskId,
            conversationId: task.conversationId ?? null,
            workspaceRoot: prepared.root,
            scope: task.mode === "plan" ? "plan" : task.goalId ? "goal" : "task",
            modeId: capabilityMode,
            values: {
              taskTitle: task.title,
              taskGoal: task.goal,
              taskJson: JSON.stringify(task),
              expectedOutputs: expectedOutputs.join(", "),
              expectedOutputsJson: JSON.stringify(expectedOutputs),
              availableToolsJson: JSON.stringify(availableNativeTools.map((tool) => tool.definition.name)),
              permissionsJson: JSON.stringify(nativeToolPermissions),
              workspaceRoot: prepared.root,
              outDir: prepared.outDir,
              mode: task.mode ?? "build",
              isSubagent: "false",
              ...(prepared.projectPath ? { projectPath: prepared.projectPath } : {})
            }
          });
          const systemPrompt = promptContributions.find((section) => section.id === NATIVE_SYSTEM_PROMPT_ID);
          if (systemPrompt) pluginSystemPrompt = systemPrompt.content;
          const extraSections = promptContributions
            .filter((section) => section.id !== NATIVE_SYSTEM_PROMPT_ID)
            .map((section) => section.formatted);
          if (extraSections.length > 0) nativePluginPromptSections = extraSections;
        } catch (error) {
          host.capture({
            taskId,
            conversationId: task.conversationId ?? null,
            runId,
            executorId,
            kind: "notice",
            role: "system",
            content: `插件提示词未注入：${errorMessage(error)}`,
            provenance: { source: "plugin-prompt" },
            executorEventId: `plugin:prompt:${runId}`
          });
        }
      }
      const nativeToolsByName = new Map(availableNativeTools.map((tool) => [tool.definition.name, tool]));
      const invokeNativeTool = async (
        request: { name: string; arguments: unknown; callId?: string }
      ): Promise<import("@hearth/agent-runtime").AgentToolResult> => {
        const tool = nativeToolsByName.get(request.name);
        if (!tool) {
          return {
            content: `执行器请求了当前 generation 未授权的工具：${request.name}`,
            isError: true,
            error: { code: "INTERNAL", retryable: false }
          };
        }
        const call: AgentToolCall = {
          id: request.callId ?? `plugin-${randomUUID()}`,
          name: request.name,
          arguments: request.arguments,
          rawArguments: JSON.stringify(request.arguments ?? {})
        };
        const authorization = await host.authorizeNativeTool({
          task,
          run,
          request: { call, definition: tool.definition },
          workspaceRoot: prepared.root,
          signal: controller.signal
        });
        if (!authorization.allowed) {
          return {
            content: `用户未允许工具 ${request.name}：${authorization.reason}`,
            isError: true,
            error: { code: "INTERNAL", retryable: false }
          };
        }
        return executeExecutorTool({
          tool,
          call,
          context: {
            workspaceRoot: prepared.root,
            outDir: prepared.outDir,
            permissions: nativeToolPermissions,
            signal: controller.signal,
            ...(task.goalId ? { goalRoot: prepared.root } : {}),
            taskId,
            runId,
            fullAccess: host.service.approvalModeForTask(task) === "full",
            mode: task.mode ?? "build"
          },
          taskId,
          runId,
          signal: controller.signal,
          ledger: ledgerForTask
        });
      };
      const adapter = host.adapters[executorId];
      if (!adapter) throw new Error(`执行器插件未提供运行适配器：${executorId}`);
      const selectedMcpLaunch = selectedMcpIds.length > 0 ? mcpBridgeLaunch({ serverIds: selectedMcpIds }) : null;
      const taskMcpServers = {
        ...(host.libraryMcp ? { hearth: host.libraryMcp } : {}),
        ...(selectedMcpLaunch ? { hearth_selected: selectedMcpLaunch } : {})
      };
      const attemptContext: ExecutorAttemptContext = {
        task,
        run,
        prepared,
        budget,
        harness: effectiveHarness ?? undefined,
        degradation: host.evidence?.budgetDirective(runId, `task:${taskId}`) ?? undefined,
        signal: controller.signal,
        fullPermission,
        operationLedger: ledgerForTask,
        runtimeJournal: new SqliteRuntimeJournal(host.service.store, taskId, runId),
        workspaceHooksEnabled,
        team: resolvedAgentMode,
        onTeamMember: (member) => {
          const key = `${member.memberId}:${member.status}`;
          if (observedTeamMembers.has(key)) return;
          observedTeamMembers.add(key);
          const event = host.service.store.appendEvent({
            type: member.status === "started"
              ? "subagent.delegated"
              : member.status === "completed"
                ? "subagent.completed"
                : "subagent.failed",
            taskId,
            runId,
            payload: {
              childId: member.memberId,
              ...(member.parentId ? { parentId: member.parentId } : {}),
              title: member.title ?? "DSH 成员",
              status: member.status,
              source: "deepseek-harness",
              at: new Date().toISOString()
            }
          });
          host.service.bus.publish(event);
        },
        steering: () => [
          ...(subagentManager?.stallNotices() ?? []),
          ...host.takeTodoEdit(taskId)
        ],
        isFullPermission: () => host.service.approvalModeForTask(task) === "full",
        contextSettings: host.context.settings(),
        nativeSettings,
        dshSettings,
        executorSettings: host.executorSettings(),
        expectedOutputs,
        mode: task.mode ?? "build",
        ...(executorId === "native" && resolvedAgentMode.effective === "team" ? { maxParallelTools: 4 } : {}),
        ...(task.goalId ? { skipBuiltinGoalTools: true } : {}),
        ...(extraNativeTools.length > 0 ? { extraNativeTools } : {}),
        ...(nativePluginPromptSections?.length ? { nativePromptSections: nativePluginPromptSections } : {}),
        ...(pluginSystemPrompt ? { pluginSystemPrompt } : {}),
        nativeTools: availableNativeTools,
        onInvokeNativeTool: invokeNativeTool,
        ...(Object.keys(taskMcpServers).length > 0 ? { mcpServers: taskMcpServers } : {}),
        ...(activeThreadId ? { activeThreadId } : {}),
        onProgress: (event) => host.publishProgress(taskId, runId, event.kind, event.message, event.detail),
        onNativeContextEvent: (event) => host.captureNativeEvent(task, run, event),
        onNativeCheckpoint: (checkpoint) => host.persistNativeCheckpoint(taskId, runId, prepared.root, checkpoint),
        ...(executorId === "native"
          ? {
              onAuthorizeTool: (request) => host.authorizeNativeTool({
                task,
                run,
                request,
                workspaceRoot: prepared.root,
                signal: controller.signal
              })
            }
          : {}),
        ...(executorId === "deepseek-harness"
          ? {
              onDshApprovalRequest: (request) => host.authorizeDshTool({
                task,
                run,
                request,
                signal: controller.signal
              })
            }
          : {}),
        onDshContextItem: (event) => host.captureDshContextEvent(task, run, event),
        onCodexContextItem: (item) => host.captureCodexItem(task, run, item),
        onCodexThreadStarted: (threadId) => {
          activeThreadId = threadId;
          attemptContext.activeThreadId = threadId;
          run.threadId = threadId;
          host.service.updateRun(runId, taskId, { threadId });
        }
      };
      const execute = async (executionPrompt: string, resume?: AgentResumeState, resumePrompt?: string): Promise<ExecutionOutcome> => {
        const cassette = executorId === "native" && host.evidence
          ? host.evidence.beginCassette(run, task, executionPrompt)
          : null;
        const invocation = {
          ...attemptContext,
          prompt: executionPrompt,
          ...(resumePrompt ? { resumePrompt } : {}),
          ...(cassette ? {
            cassette: {
              mode: "record" as const,
              recorder: cassette.recorder,
              onToolCatalogDigest: (digest: string) => cassette.session.setToolCatalogDigest(digest)
            },
            onModelRequest: (info: {
              requestFingerprint: string;
              messageCount: number;
              toolCount: number;
              turn: number;
              request: unknown;
            }) => host.evidence?.recordModelRequest(runId, info)
          } : {})
        };
        try {
          const outcome = resume && adapter.resume
            ? await adapter.resume({ ...invocation, resume })
            : await adapter.execute(invocation);
          cassette?.session.finish({
            status: outcome.status,
            turns: outcome.turns ?? null,
            toolCalls: outcome.toolCalls ?? null,
            usage: outcome.usage ?? null,
            question: outcome.question ?? null,
            failure: outcome.failure ?? null
          });
          host.appendTeamOutcome(taskId, runId, resolvedAgentMode, outcome.team);
          return outcome;
        } catch (error) {
          cassette?.session.finish({
            status: "failed",
            error: error instanceof Error ? error.message : String(error)
          });
          host.appendTeamOutcome(taskId, runId, resolvedAgentMode);
          throw error;
        }
      };

      const rememberSession = (outcome: ExecutionOutcome) => {
        if (!outcome.threadId) return;
        activeThreadId = outcome.threadId;
        attemptContext.activeThreadId = outcome.threadId;
        if (run.threadId !== outcome.threadId) {
          run.threadId = outcome.threadId;
          host.service.updateRun(runId, taskId, { threadId: outcome.threadId });
        }
      };
      let result = await execute(prompt, resumeState, input.resumePrompt ?? undefined);
      rememberSession(result);
      host.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && host.stopping);
      if (result.status === "budget_exceeded") return host.finishBudgetExhausted(taskId, run, result, budget);
      if (result.status === "waiting_input") return host.finishWaitingInput(taskId, run, result);
      host.assertCompleted(result);
      let finalText = "";
      if (task.mode === "plan" && task.planId && host.plans) {
        const planMarkdown = result.planMarkdown?.trim() || result.finalResponse.trim();
        finalText = planMarkdown;
        host.plans.onPlanningTaskReady(taskId, planMarkdown, null, {
          runId
        });
      } else {
        for (let repairAttempt = 1; repairAttempt <= 2; repairAttempt += 1) {
          const issues = await host.deliveryIssues(task, prepared, expectedOutputs);
          if (issues.length === 0) break;
          const missing = missingExpectedOutputs(prepared.outDir, expectedOutputs);
          const repairPrompt = buildDeliveryRepairPrompt({ task, prepared, expectedOutputs, missing, issues, attempt: repairAttempt }) + permissionNote;
          result = await execute(repairPrompt, result.resume, repairPrompt);
          rememberSession(result);
          host.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && host.stopping);
          if (result.status === "budget_exceeded") return host.finishBudgetExhausted(taskId, run, result, budget);
          if (result.status === "waiting_input") return host.finishWaitingInput(taskId, run, result);
          host.assertCompleted(result);
        }
        const remainingIssues = await host.deliveryIssues(task, prepared, expectedOutputs);
        if (remainingIssues.length > 0) throw new Error(remainingIssues.join("\n"));
        finalText = result.planMarkdown?.trim() || result.finalResponse.trim();
      }
      if (!finalText) throw new Error(task.mode === "plan" ? "规划执行器没有返回方案" : "执行器没有返回最终总结");
      host.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && host.stopping);
      const artifacts = task.mode === "plan" || expectedOutputs.length === 0 ? [] : publishArtifacts({
        task, run, outDir: prepared.outDir, artifactBase: host.artifactBase, expectedOutputs, inputs: prepared.inputs,
        excludeRelativePaths: ["HANDOFF.md"],
        executor: { id: executorId, threadId: result.threadId, label: result.label, usage: result.usage },
        ...(executorId === "codex" ? { codex: { threadId: result.threadId, profileLabel: result.label, usage: result.usage } } : {})
      });
      for (const artifact of artifacts) {
        host.service.publishArtifact(artifact);
        host.capture({
          taskId, conversationId: task.conversationId ?? null, runId, executorId,
          kind: "artifact", role: "system", content: `${artifact.relativePath}\nsha256: ${artifact.sha256}\nbytes: ${artifact.bytes}`,
          provenance: { source: "artifact", artifactId: artifact.id, path: artifact.relativePath, mimeType: artifact.mimeType },
          executorEventId: `artifact:${artifact.id}`
        });
      }
      if (finalText) {
        host.capture({
          taskId, conversationId: task.conversationId ?? null, runId, executorId,
          kind: "assistant_message", role: "assistant", content: finalText,
          provenance: { source: "executor-final", executorId, label: result.label }, executorEventId: `final:${runId}`
        });
      }
      if (executorId === "codex" && result.usage?.inputTokens) {
        host.rememberTaskContextUsage(task, executorId, result.usage.inputTokens, result.usage.outputTokens ?? 0, {
          executor: result.usage.inputTokens
        });
      }
      const runUsage = host.usageWithMetrics(result.usage, result.turns, result.toolCalls);
      host.service.updateRun(runId, taskId, {
        status: "completed", threadId: result.threadId, endedAt: new Date().toISOString(),
        usage: runUsage, executorId, failure: null
      });
      const completedRun: RunRecord = {
        ...run,
        status: "completed",
        threadId: result.threadId,
        usage: runUsage
      };
      // External irreversible actions (push/PR/comment) always cross an
      // approval gate, including in full-access mode. Full access widens local
      // tools; it must not silently turn a local commit into a remote push.
      const approvalKind = approvalKindForTask(task);
      if (approvalKind) {
        if (!host.approvals) throw new Error("审批管理器未启动，无法安全执行外部动作");
        const request = await host.buildApproval(task, approvalKind, prepared);
        host.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && host.stopping);
        host.service.updateTask(taskId, {
          status: "waiting_approval", currentRunId: runId, nextAction: "等待你确认外部动作",
          error: null, resultSummary: finalText
        }, runId);
        host.goals?.onTaskGated(task, "approval");
        await host.approvals.request({ ...request, taskId, runId, ...(task.goalId ? { goalId: task.goalId } : {}) });
        return { status: "waiting_approval", run: completedRun, executorId, outDir, error: null, failure: null, aborted: controller.signal.aborted, leaseLost: false, cancelled: false };
      }
      if (host.hasPendingFollowUp(taskId)) {
        host.service.updateTask(taskId, {
          status: "running", currentRunId: runId, nextAction: "收到补充信息，正在继续",
          error: null, resultSummary: finalText
        }, runId);
        host.refreshTaskSummary(taskId);
        return { status: "completed", run: completedRun, executorId, outDir, error: null, failure: null, aborted: controller.signal.aborted, leaseLost: false, cancelled: false, queuedFollowUp: true };
      }
      host.service.updateTask(taskId, {
        status: "completed", currentRunId: runId, nextAction: "产物已保存",
        error: null, resultSummary: finalText
      }, runId);
      host.refreshTaskSummary(taskId);
      void host.conversationContext?.refreshAfterTask(taskId).catch(() => undefined);
      host.writeRunEvidence(taskId, runId);
      if (task.planId && host.plans) {
        try {
          if (task.mode === "plan") {
            host.plans.onPlanningTaskCompleted(taskId, { runId });
          }
          else host.plans.onExecutionTaskCompleted(taskId);
        } catch (error) {
          host.capture({
            taskId, conversationId: task.conversationId ?? null, runId, executorId,
            kind: "notice", role: "system",
            content: `计划结算失败：${errorMessage(error)}`,
            provenance: { source: "plan-service", eventType: "plan.settle.failed" },
            executorEventId: `plan:settle:${runId}`
          });
        }
      }
      if (task.goalId && host.goals) {
        try {
          const decision = await host.goals.onRunCompleted({
            task,
            run: completedRun,
            outDir: prepared.outDir,
            workspaceRoot: prepared.root,
            finalResponse: result.finalResponse
          });
          if (decision.action === "continue") {
            host.enqueueGoalFollowUp(taskId, decision.prompt);
            host.service.updateTask(taskId, {
              status: "running", currentRunId: runId, nextAction: decision.detail,
              error: null, resultSummary: result.finalResponse
            }, runId);
            host.refreshTaskSummary(taskId);
            return { status: "completed", run: completedRun, executorId, outDir, error: null, failure: null, aborted: controller.signal.aborted, leaseLost: false, cancelled: false, queuedFollowUp: true };
          }
          if (decision.action === "done") {
            host.service.updateTask(taskId, { nextAction: "目标已完成", resultSummary: result.finalResponse }, runId);
          } else if (decision.action !== "none") {
            host.service.updateTask(taskId, { nextAction: decision.detail, resultSummary: result.finalResponse }, runId);
          }
        } catch (goalError) {
          host.capture({
            taskId, conversationId: task.conversationId ?? null, runId, executorId,
            kind: "notice", role: "system",
            content: `目标轮次结算失败：${errorMessage(goalError)}`,
            provenance: { source: "goal-service", eventType: "goal.settle.failed" },
            executorEventId: `goal:settle:${runId}`
          });
        }
      }
      return { status: "completed", run: completedRun, executorId, outDir, error: null, failure: null, aborted: controller.signal.aborted, leaseLost: false, cancelled: false };
    } catch (error) {
      if (controller.signal.aborted && host.steering.has(taskId)) {
        host.service.updateRun(runId, taskId, { status: "cancelled", endedAt: new Date().toISOString(), failure: null });
        host.service.updateTask(taskId, {
          status: "running", currentRunId: runId, nextAction: "正在应用补充信息", error: null
        }, runId);
        return {
          status: "cancelled", run: { ...run, status: "cancelled" }, executorId, outDir,
          error, failure: null, aborted: true, leaseLost: false, cancelled: false, steered: true
        };
      }
      if (host.pauseRequested.has(taskId) && controller.signal.aborted && !host.cancelled.has(taskId)) {
        const endedAt = new Date().toISOString();
        const pausedRun: RunRecord = {
          ...run,
          status: "cancelled",
          endedAt,
          failure: null
        };
        host.service.updateRun(runId, taskId, {
          status: "cancelled",
          endedAt,
          failure: null
        });
        const pausedTask = host.service.updateTask(taskId, {
          status: "paused",
          currentRunId: runId,
          nextAction: "已暂停，继续时会从最近检查点恢复",
          error: null
        }, runId);
        host.goals?.onTaskGated(pausedTask, "pause");
        const resume = host.resumeReference(pausedTask);
        const result: AttemptResult = {
          status: "paused",
          run: pausedRun,
          executorId,
          outDir,
          error: null,
          failure: null,
          aborted: true,
          leaseLost: false,
          cancelled: false
        };
        host.writeRunEvidence(taskId, runId);
        host.resolvePauseWaiter(taskId, { task: pausedTask, resume });
        return result;
      }
      const failure = host.markRunFailed(taskId, runId, error, controller.signal.aborted, run.leaseEpoch ?? 0);
      if (host.plans && !failure.cancelled) {
        try {
          host.plans.onTaskFailed(taskId, errorMessage(error));
        } catch { /* plan already terminal */ }
      }
      host.refreshTaskSummary(taskId, { lastFailure: failure.failure });
      return {
        status: failure.cancelled ? "cancelled" : "failed",
        run: { ...run, status: failure.cancelled ? "cancelled" : "failed", failure: failure.failure },
        executorId, outDir, error, failure: failure.failure,
        aborted: controller.signal.aborted, leaseLost: failure.leaseLost, cancelled: failure.cancelled
      };
    } finally {
      host.browserSecretsByRun.delete(runId);
    }
}

export async function authorizeNativeTool(host: SchedulerHost, input: {
    task: TaskRecord;
    run: RunRecord;
    request: AgentToolAuthorizationRequest;
    workspaceRoot: string;
    signal: AbortSignal;
  }): Promise<AgentToolAuthorization> {
    const toolName = input.request.call.name;
    const classification = classifyTool(toolName);
    if (input.signal.aborted) return { allowed: false, reason: "任务已取消" };
    if (toolName === "plugin_manager") {
      if (!isPluginHighRiskAction(input.request.call.arguments)) return { allowed: true };
      if (!host.approvals) return { allowed: false, reason: "审批管理器未启动，无法执行插件变更" };
      const pluginArguments = input.request.call.arguments && typeof input.request.call.arguments === "object" && !Array.isArray(input.request.call.arguments)
        ? input.request.call.arguments as Record<string, unknown>
        : {};
      const action = String(pluginArguments.action ?? "unknown");
      const pluginId = typeof pluginArguments.pluginId === "string" ? pluginArguments.pluginId : null;
      const plan = pluginArguments.plan && typeof pluginArguments.plan === "object" && !Array.isArray(pluginArguments.plan)
        ? pluginArguments.plan as import("@hearth/plugin-api").PluginChangePlanV1
        : null;
      const validation = plan ? host.pluginHost?.validatePlan(plan) : null;
      const summary = `变更 Hearth 插件：${action}${pluginId ? `（${pluginId}）` : ""}`;
      const pending = await host.approvals.requestTool({
        taskId: input.task.id,
        runId: input.run.id,
        toolName,
        summary,
        target: { tool: toolName, arguments: pluginArguments },
        preview: {
          action,
          pluginId,
          riskLevel: plan?.riskLevel ?? null,
          requiresApproval: plan?.requiresApproval ?? null,
          approvalReasons: plan?.approvalReasons ?? null,
          permissions: plan?.permissions ?? null,
          pendingBuilds: validation?.pendingBuilds ?? [],
          approvedBuilds: Array.isArray(pluginArguments.approvedBuilds) ? pluginArguments.approvedBuilds : [],
          source: pluginArguments.source ?? null
        }
      });
      const decision = await awaitToolDecision(pending, input.signal, host.approvals, toolName);
      return decision.allowed
        ? { allowed: true }
        : { allowed: false, reason: decision.reason || "插件变更未获批准" };
    }
    const argumentsValue = approvalArguments(input.request.call.arguments);
    const visibleArgumentsValue = redactBrowserToolArguments(toolName, argumentsValue);
    const summary = toolApprovalSummary(toolName, input.request.call.arguments);
    const permissionMode = host.service.permissionModeForTask(input.task);
    const policyMode = policyPermissionMode(permissionMode);
    const context = host.service.store.listScheduleRunByTask(input.task.id) ? "scheduled" as const : "interactive" as const;
    const browserPage = host.browserSessions.activeTab(input.task.id);
    const browserSnapshot = host.browserSessions.latestSnapshot(input.task.id);
    const rawBrowserArguments = input.request.call.arguments && typeof input.request.call.arguments === "object" && !Array.isArray(input.request.call.arguments)
      ? input.request.call.arguments as Record<string, unknown>
      : {};
    const elementRef = typeof rawBrowserArguments.ref === "string" ? rawBrowserArguments.ref : null;
    const browserElementName = elementRef
      ? browserSnapshot?.elements.find((element: any) => element.ref === elementRef)?.name ?? null
      : null;
    let action: ResolvedAction | null;
    try {
      const resolved = resolveToolAction({
        toolName,
        argumentsValue,
        mcpArgumentsValue: input.request.call.arguments,
        summary,
        workspaceRoot: input.workspaceRoot,
        permissionMode,
        context,
        browserUrl: redactBrowserUrl(browserPage?.page.url() || browserPage?.url || ""),
        browserElementName
      });
      action = resolved;
    } catch (error) {
      return { allowed: false, reason: `工具 ${toolName} 无法绑定到真实动作：${errorMessage(error)}` };
    }
    if (!action) {
      const policyAction = policyActionForTool(toolName, classification, visibleArgumentsValue);
      const enforcement = host.evidence?.decidePolicy({
        task: input.task,
        runId: input.run.id,
        action: policyAction,
        permissionMode: policyMode,
        context
      });
      if (enforcement && !enforcement.allow) {
        return { allowed: false, reason: `策略拒绝（${enforcement.evaluation.ruleId ?? "默认规则"}）：${enforcement.reason}` };
      }
      const requiresApproval = enforcement ? enforcement.requireApproval : classification.requiresApproval;
      return requiresApproval
        ? { allowed: false, reason: `工具 ${toolName} 无法确认外部影响，已拒绝执行` }
        : { allowed: true };
    }
    const actionPolicy = decideActionPolicy(action, { permissionMode, context, preauthorized: false });
    if (!actionPolicy.allowed) return { allowed: false, reason: actionPolicy.reason };
    // Policy as code is the authoritative decision point. Action Policy keeps
    // resolving and classifying the concrete action; this engine decides.
    const enforcement = host.evidence?.decidePolicy({
      task: input.task,
      runId: input.run.id,
      action: policyActionFromResolved(action, toolName),
      permissionMode: policyMode,
      context
    });
    if (enforcement && !enforcement.allow) {
      return { allowed: false, reason: `策略拒绝（${enforcement.evaluation.ruleId ?? "默认规则"}）：${enforcement.reason}` };
    }
    // Foreground tool prompts are gone: the policy engine still denies, but
    // there is no interactive approval gate on this path.
    return { allowed: true };
}

export async function authorizeDshTool(host: SchedulerHost, input: {
    task: TaskRecord;
    run: RunRecord;
    request: DshApprovalRequest;
    signal: AbortSignal;
  }): Promise<DshApprovalOutcome> {
    if (input.signal.aborted) return "cancelled";
    const permissionMode = host.service.approvalModeForTask(input.task);
    const policyMode = policyPermissionMode(permissionMode);
    const metadata = dshApprovalMetadata(input.request);
    const classification = classifyTool(input.request.toolName);
    const enforcement = host.evidence?.decidePolicy({
      task: input.task,
      runId: input.run.id,
      action: policyActionForTool(input.request.toolName, classification, metadata),
      permissionMode: policyMode,
      context: "interactive"
    });
    if (enforcement && !enforcement.allow) {
      host.publishProgress(
        input.task.id,
        input.run.id,
        "notice",
        `策略拒绝 ${input.request.toolName}：${enforcement.reason}`
      );
      return "rejected";
    }
    // Foreground tool prompts are gone: the policy engine still denies, but
    // there is no interactive approval gate on this path.
    return "allowed-once";
}
