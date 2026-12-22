import { isTextDraftTask, DRAFT_INSTRUCTION } from "./draft-intent.ts";
import { localTimeLine } from "./local-time.ts";
import { nativeTaskInstructions } from "./native-task-instructions.ts";
import type { BudgetDimension, RunBudget, RunUsage, TaskPermissions, TaskProgressDetail, TaskRecord } from "@hearth/core";
import { defaultApprovalForProfile, effectivePermissionProfile, EXECUTION_PROFILES, isFullAccessProfile, networkModeForProfile, resolveContextWindowPolicy } from "@hearth/core";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import {
  CODING_RUN_BUDGET,
  GENERAL_RUN_BUDGET,
  withBudgetDefaults,
  CODING_REMINDERS,
  codingFinishIssue,
  codingHarnessEnabled,
  codingPromptSections,
  createAgentState,
  composeTaskPromptSections,
  defaultTaskPermissions,
  executionContractPrompt,
  discoverInstructions,
  goalContinuationPrompt,
  goalFinishIssue,
  loadWorkspaceHooks,
  memoryIndexBlock,
  recordGoalTurns,
  todoFinishIssue,
  instructionsBlock,
  resolveHarnessProfile,
  resolveRetryPolicy,
  resolveTaskProfile,
  runAgent,
  imagePartFromFile,
  zeroUsage,
  cassetteModel,
  cassetteTools,
  describeModelRequest,
  modelRequestFingerprint,
  toolCatalogDigest,
  type CassetteMode,
  type CassetteSource,
  type ExchangeRecorder,
  type AgentCheckpoint,
  type AgentFailure,
  type ContextSummary,
  type AgentMessage,
  type AgentContentPart,
  type AgentModel,
  type AgentResumeState,
  type AgentRunResult,
  type AgentPostEditEvent,
  type AgentTool,
  type AgentToolAuthorization,
  type AgentToolAuthorizationRequest,
  type AgentToolContext,
  type HarnessMode,
  type JournalSink,
  type OperationLedger,
  type RetryPolicy,
  type RuntimeEvent
} from "@hearth/agent-runtime";
import { wantsDirectFileRead, wantsCodeExecution, wantsGithubAccess, wantsPublicWebResearch, wantsScreenshot } from "./task-intent.ts";
import { supportsToolCalling, streamAgentTurn } from "./model-agent.ts";
import { completeChat } from "./model-client.ts";
import { getBackgroundTaskRegistry } from "./background-tasks.ts";
import { DOSSIER_DIR, HEARTH_ROOT, WORKSTYLE_PATH } from "./config.ts";
import { DossierStore, dossierPromptBlock } from "./dossier.ts";
import { WorkstyleStore, workstylePromptBlock } from "./workstyle.ts";
import type { ModelSettings } from "./model-settings.ts";
import type { EffectiveHarnessConfig } from "./evidence/variant.ts";
import type { DegradationDirective } from "./evidence/cost.ts";
import type { PreparedWorkspace } from "./workspace.ts";
import { browserToolSecrets, redactBrowserToolArguments, redactKnownSecrets } from "./browser-redaction.ts";

export const DEFAULT_RUN_BUDGET: RunBudget = { ...GENERAL_RUN_BUDGET };

export const NATIVE_PLAN_TOOL_NAMES = [
  "read_file",
  "read_desktop_file",
  "read_document",
  "read_tool_output",
  "list_files",
  "search_text",
  "glob",
  "grep",
  "shell",
  "shell_output",
  "fetch_url",
  "todo_read",
  "todo_write",
  "memory_read",
  "memory_search",
  "ask_user",
  "submit_plan",
  "agent",
  "agent_status",
  "agent_wait",
  "agent_kill",
  "agent_cancel",
  "agent_resume",
  "agent_send",
  "delegate_task"
] as const;

const CODING_SECTION_LABELS: Record<string, string> = {
  rules: "代码工作规则",
  tools: "工具说明",
  environment: "环境与权限",
  memory: "仓库记忆",
  dossier: "项目档案",
  workstyle: "工作风格",
  instructions: "仓库指令",
  mode: "模式约束",
  skills: "技能路由",
  extra: "任务与执行契约"
};

export interface NativeSystemPromptBuildInput {
  task: TaskRecord;
  expectedOutputs: string[];
  availableTools: string[];
  workspaceRoot: string;
  outDir: string;
  permissions: TaskPermissions;
  mode: "build" | "plan";
  isSubagent?: boolean;
  skipBuiltinGoalTools?: boolean;
  projectPath?: string;
}

export interface NativeSystemPromptSection {
  id: string;
  label: string;
  content: string;
}

export function nativeSystemPromptSectionsFor(input: NativeSystemPromptBuildInput): NativeSystemPromptSection[] {
  const screenshotTask = wantsScreenshot(`${input.task.title}\n${input.task.goal}`);
  const githubTask = wantsGithubAccess(`${input.task.title}\n${input.task.goal}`);
  const codeTask = wantsCodeExecution(`${input.task.title}\n${input.task.goal}`);
  const researchTask = wantsPublicWebResearch(`${input.task.title}\n${input.task.goal}`);
  const directRead = wantsDirectFileRead(input.task.goal) && input.expectedOutputs.length === 0;
  const profile = !directRead && codingHarnessEnabled()
    ? resolveHarnessProfile({
        taskKind: input.task.taskKind,
        hasRepository: existsSync(join(input.workspaceRoot, ".git")),
        codeIntent: codeTask || githubTask
      })
    : "general";
  const coding = profile === "coding";
  const taskProfile = resolveTaskProfile({ task: input.task, coding, screenshot: screenshotTask, research: researchTask });
  const goalBlock = !directRead && !input.isSubagent && !input.skipBuiltinGoalTools
    ? goalContinuationPrompt(input.workspaceRoot)
    : null;
  const memoryIndex = coding ? memoryIndexBlock(input.workspaceRoot) : null;
  const projectDossier = coding && !input.isSubagent && input.task.projectId
    ? dossierPromptBlock(new DossierStore(DOSSIER_DIR).read(input.task.projectId, input.projectPath))
    : null;
  const workstyleBlock = coding && !input.isSubagent
    ? workstylePromptBlock(new WorkstyleStore(WORKSTYLE_PATH).read(input.projectPath))
    : null;
  const taskExtras = [
    ...(taskProfile.hints.length > 0 ? [`## ${taskProfile.label} profile\n${taskProfile.hints.map((hint) => `- ${hint}`).join("\n")}`] : []),
    ...(goalBlock ? [goalBlock] : [])
  ];
  if (coding) {
    return codingPromptSections({
      workspaceRoot: input.workspaceRoot,
      outDir: input.outDir,
      permissions: input.permissions,
      ...(memoryIndex ? { memoryIndex } : {}),
      ...(projectDossier ? { dossier: projectDossier } : {}),
      ...(workstyleBlock ? { workstyle: workstyleBlock } : {}),
      mode: input.mode,
      availableTools: input.availableTools,
      extraInstructions: [
        ...(input.mode === "plan" ? [planModeSystemPrompt(input.task, input.availableTools)] : []),
        `Current task: ${input.task.title}`,
        `Expected outputs: ${input.expectedOutputs.join(", ") || "(none required)"}`,
        `Task language: reply in the user's language; keep code, identifiers and commit messages in English.`,
        ...taskExtras
      ]
    }).map((section) => ({
      id: section.id,
      label: CODING_SECTION_LABELS[section.id] ?? section.id,
      content: section.content
    }));
  }
  return nativeSystemPromptSections(input.task, input.expectedOutputs, input.availableTools, taskExtras);
}

export interface NativeRunOptions {
  task: TaskRecord;
  prepared: PreparedWorkspace;
  settings: ModelSettings;
  prompt: string;
  permissions?: TaskPermissions;
  budget?: RunBudget;
  signal: AbortSignal;
  runId?: string;
  taskId?: string;
  operationLedger?: OperationLedger;
  /** Generation-scoped availability for legacy .hearth/hooks.json compatibility. */
  workspaceHooksEnabled?: boolean;
  journalPath?: string;
  journalSink?: JournalSink;
  goalRoot?: string;
  maxGoalRounds?: number;
  /** Team mode raises the per-turn tool concurrency so independent members run in parallel. */
  maxParallelTools?: number;
  /** Host-managed goal tasks bind get_goal/update_goal themselves. */
  skipBuiltinGoalTools?: boolean;
  retryPolicy?: RetryPolicy;
  stallPolicy?: { warnMs?: number; abortMs?: number };
  checkpointPolicy?: { everyTurns?: number; everyToolCalls?: number; maxSnapshots?: number };
  mode?: HarnessMode;
  resume?: AgentResumeState;
  isSubagent?: boolean;
  expectedOutputs: string[];
  onProgress?: (event: { kind: string; message: string; detail?: TaskProgressDetail }) => void;
  onContextEvent?: (event: RuntimeEvent) => void;
  onCheckpoint?: (checkpoint: AgentCheckpoint) => void | Promise<void>;
  afterEdit?: (event: AgentPostEditEvent) => void | Promise<void>;
  onAuthorizeTool?: (request: AgentToolAuthorizationRequest) => Promise<AgentToolAuthorization>;
  isFullPermission?: () => boolean;
  extraTools?: AgentTool[];
  /** Prompt sections supplied by the generation-pinned plugin registry. */
  pluginPromptSections?: string[];
  /** First-party prompt provider content that replaces the built-in system composer. */
  pluginSystemPrompt?: string;
  /** Extra finish gates (for example: a browser task must have a passing assertion). */
  finishGuards?: Array<() => string | null>;
  steering?: () => AgentMessage[];
  onContextSummary?: (messages: AgentMessage[], signal: AbortSignal) => Promise<ContextSummary>;
  toolRetryPolicy?: {
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    jitter?: number;
    retryableCodes?: string[];
  };
  toolCircuitBreaker?: {
    maxConsecutiveFailures?: number;
  };
  /** Task-level harness variant applied to this run. */
  harness?: EffectiveHarnessConfig;
  /** Budget-driven degradation directive applied to this run. */
  degradation?: DegradationDirective;
  /**
   * Runtime cassette plane. `record` wraps the real model/tools and captures
   * every exchange; `strict_replay` accepts only recorded exchanges; and
   * `live_on_divergence` replays when possible and reports the first leave.
   */
  cassette?: {
    mode: CassetteMode;
    recorder?: ExchangeRecorder;
    source?: CassetteSource;
    onDivergence?: (info: { category: string; fingerprint: string; detail: Record<string, unknown> }) => void;
    /** Persists the exact live tool-catalog digest so strict replay can match tool calls. */
    onToolCatalogDigest?: (digest: string) => void;
  };
  /** Called for every model request with its canonical fingerprint. */
  onModelRequest?: (info: {
    requestFingerprint: string;
    messageCount: number;
    toolCount: number;
    turn: number;
    request: unknown;
  }) => void;
}

export interface NativeRunResult {
  status: AgentRunResult["status"];
  finalResponse: string;
  usage: RunUsage;
  turns: number;
  toolCalls: number;
  question: string | null;
  planPath?: string | null;
  planSubmitted?: boolean;
  waitingKind?: "plan_approval" | "needs_input";
  outputs: string[];
  messages?: AgentMessage[];
  failure?: AgentFailure;
  budgetExhaustion?: { dimension: BudgetDimension; limit: number };
}

export function workspaceHooksFor(options: Pick<NativeRunOptions, "prepared" | "workspaceHooksEnabled">) {
  const trusted = process.env.HEARTH_TRUST_WORKSPACE_HOOKS === "1";
  if (options.workspaceHooksEnabled === false) {
    return {
      hooks: [],
      path: join(options.prepared.root, ".hearth", "hooks.json"),
      trusted,
      skipped: 0
    };
  }
  return loadWorkspaceHooks(options.prepared.root, trusted);
}
//runNativeTask() 把模型、工具、提示词和回调装配起来
export async function runNativeTask(options: NativeRunOptions): Promise<NativeRunResult> {
  const runtimeSettings = runtimeSettingsFor(options);
  if (!supportsToolCalling(runtimeSettings.protocol)) {
    throw new Error(`当前模型协议不支持工具调用：${runtimeSettings.protocol}`);
  }
  const screenshotTask = wantsScreenshot(`${options.task.title}\n${options.task.goal}`);
  const githubTask = wantsGithubAccess(`${options.task.title}\n${options.task.goal}`);
  const codeTask = wantsCodeExecution(`${options.task.title}\n${options.task.goal}`);
  const researchTask = wantsPublicWebResearch(`${options.task.title}\n${options.task.goal}`);
  const directRead = wantsDirectFileRead(options.task.goal) && options.expectedOutputs.length === 0;
  const profile = !directRead && codingHarnessEnabled()
    ? resolveHarnessProfile({
        taskKind: options.task.taskKind,
        hasRepository: existsSync(join(options.prepared.root, ".git")),
        codeIntent: codeTask || githubTask
      })
    : "general";
  const coding = profile === "coding";
  const taskProfile = resolveTaskProfile({ task: options.task, coding, screenshot: screenshotTask, research: researchTask });
  const permissions = options.permissions ?? defaultTaskPermissions({
    workspaceRoot: options.prepared.root,
    outDir: options.prepared.outDir,
    networkHosts: options.task.networkHosts,
    ...(options.task.taskKind === "workspace" || githubTask || codeTask ? { writeRoots: [options.prepared.outDir, options.prepared.root] } : {}),
    extraTools: [
      ...(options.task.taskKind === "workspace" || githubTask || codeTask ? ["shell"] : []),
      ...(screenshotTask ? ["capture_screen"] : [])
    ]
  });
  // 计划是所有真实交付任务的第一个动作，不限于 coding profile。
  Object.assign(permissions, withPlanTools(permissions));
  if (coding) {
    permissions.tools = [
      ...new Set([
        ...permissions.tools,
        "run_tests",
        "diagnostics",
        "rewind",
        "rewind_turn",
        "shell_output",
        "shell_wait",
        "shell_kill",
        "memory_read",
        "memory_write",
        "memory_search",
        ...(options.skipBuiltinGoalTools ? [] : ["get_goal", "create_goal", "update_goal"])
      ])
    ];
  } else if (!options.isSubagent && !options.skipBuiltinGoalTools) {
    permissions.tools = [...new Set([...permissions.tools, "get_goal", "create_goal", "update_goal"])];
  }

  if (taskProfile.workflow && !permissions.tools.includes("workflow")) permissions.tools.push("workflow");
  for (const tool of options.extraTools ?? []) {
    if (!permissions.tools.includes(tool.definition.name)) permissions.tools.push(tool.definition.name);
  }
  // 只有 danger 档位才把工具面整体放开；trusted 档位整盘可写但网络按 allowlist，
  // 工作区 / 只读档位连 fullAccess 都不会走到这里。
  const permissionProfile = effectivePermissionProfile(permissions);
  const fullPermission = (options.isFullPermission?.() ?? false) && permissionProfile === "danger";
  if (fullPermission) {
    const filesystemRoot = resolve("/");
    const systemRoot = process.env.SystemDrive ? `${process.env.SystemDrive}${sep}` : filesystemRoot;
    permissions.fullAccess = true;
    permissions.approvalMode = "full";
    permissions.readRoots = [...new Set([filesystemRoot, systemRoot, options.prepared.root, options.prepared.outDir])];
    permissions.writeRoots = [...new Set([filesystemRoot, systemRoot, options.prepared.root, options.prepared.outDir])];
    const allTools = (options.extraTools ?? []).map((tool) => tool.definition.name);
    permissions.tools = [...new Set(allTools)];
  }
  if (options.mode === "plan") {
    permissions.tools = [...NATIVE_PLAN_TOOL_NAMES];
  }
  const planMode = options.mode === "plan";
  const planToolNames = new Set<string>(NATIVE_PLAN_TOOL_NAMES);

  const drafting = !coding && isTextDraftTask({ ...options.task, expectedOutputs: options.expectedOutputs });
  const draftTools = new Set(["read_file", "write_file", "finish_task", "ask_user"]);
  const toolsForRun = dedupeTools([...(options.extraTools ?? [])])
    .filter((tool) => !planMode || planToolNames.has(tool.definition.name))
    .filter((tool) => !directRead || ["read_file", "read_desktop_file", "read_document", "finish_task"].includes(tool.definition.name))
    .filter((tool) => !drafting || draftTools.has(tool.definition.name))
    .map((tool) => directRead && tool.definition.name === "read_file" ? directReadTool(tool) : tool)
    .map((tool) => !drafting || tool.definition.name !== "write_file" ? tool : {
      ...tool,
      execute: async (input: unknown, context: AgentToolContext) => {
        const saved = await tool.execute(input, context);
        if (saved.isError) return saved;
        const content = (input as { content: string }).content;
        return { ...saved, action: "finish" as const, summary: content, outputs: options.expectedOutputs };
      }
    });
  const availableTools = toolsForRun.map((tool) => tool.definition.name);
  const baseDirectTools = planMode
    ? [...NATIVE_PLAN_TOOL_NAMES]
    : [...taskProfile.directTools, ...deliveryToolsFor(options.expectedOutputs)]
      .filter((name) => availableTools.includes(name));
  const delegationTools = (options.extraTools ?? [])
    .map((tool) => tool.definition.name)
    .filter((name) => name === "agent" || name === "delegate_task");
  const directTools = [...new Set([...baseDirectTools, ...delegationTools])];
  const pluginSections = (options.pluginPromptSections ?? []).map((content, index) => ({
    id: `plugin-${index + 1}`,
    label: `插件提示词 ${index + 1}`,
    content
  }));
  const systemSections = [
    ...(options.pluginSystemPrompt !== undefined
      ? [{ id: "plugin-system", label: "插件系统提示词", content: options.pluginSystemPrompt }]
      : nativeSystemPromptSectionsFor({
          task: options.task,
          expectedOutputs: options.expectedOutputs,
          availableTools,
          workspaceRoot: options.prepared.root,
          outDir: options.prepared.outDir,
          permissions,
          mode: options.mode ?? "build",
          isSubagent: options.isSubagent === true,
          skipBuiltinGoalTools: options.skipBuiltinGoalTools === true,
          ...(options.prepared.projectPath ? { projectPath: options.prepared.projectPath } : {})
        })),
    ...pluginSections
  ].filter((section) => section.content.trim().length > 0);
  const systemPrompt = systemSections.map((section) => section.content).join("\n\n");
  const resume = options.resume ? refreshNativeResume(options.resume, systemPrompt, options.prompt, options.prepared.outDir) : undefined;
  let budgetExhaustion: NativeRunResult["budgetExhaustion"];
  const state = options.resume?.state ?? createAgentState(options.prepared.root);
  const workspaceHooks = workspaceHooksFor(options);
  //具体实现
  const backgroundTasks = getBackgroundTaskRegistry();
  const baseModel: AgentModel = drafting
    ? draftModelAdapter(runtimeSettings, resolve(options.prepared.outDir, options.expectedOutputs[0] ?? "result.md"))
    : modelAdapter(runtimeSettings, options.onModelRequest);
  const model: AgentModel = options.cassette
    ? cassetteModel(baseModel, {
        mode: options.cassette.mode,
        runId: options.runId ?? options.taskId ?? options.task.id,
        modelId: runtimeSettings.model,
        protocol: runtimeSettings.protocol,
        sampling: {
          temperature: 0.2,
          maxTokens: runtimeSettings.maxOutputTokens,
          reasoningEffort: runtimeSettings.reasoningEffort ?? "max"
        },
        ...(options.cassette.recorder ? { recorder: options.cassette.recorder } : {}),
        ...(options.cassette.source ? { source: options.cassette.source } : {}),
        ...(options.cassette.onDivergence ? { onDivergence: options.cassette.onDivergence } : {})
      })
    : baseModel;
  if (options.cassette?.onToolCatalogDigest) {
    options.cassette.onToolCatalogDigest(toolCatalogDigest(toolsForRun));
  }
  const runtimeTools = options.cassette
    ? cassetteTools(toolsForRun, {
        mode: options.cassette.mode,
        runId: options.runId ?? options.taskId ?? options.task.id,
        catalogDigest: toolCatalogDigest(toolsForRun),
        ...(options.cassette.recorder ? { recorder: options.cassette.recorder } : {}),
        ...(options.cassette.source ? { source: options.cassette.source } : {}),
        ...(options.cassette.onDivergence ? { onDivergence: options.cassette.onDivergence } : {})
      })
    : toolsForRun;
  const result = await runAgent({
    model,
    tools: runtimeTools,
    goal: options.prompt,
    initialUserParts: taskImageParts(options.task),
    systemPrompt,
    budget: withBudgetDefaults(options.budget, coding ? CODING_RUN_BUDGET : DEFAULT_RUN_BUDGET),
    permissions,
    workspaceRoot: options.prepared.root,
    outDir: options.prepared.outDir,
    state,
    profile,
    mode: options.mode ?? "build",
    toolTimeoutMs: taskProfile.toolTimeoutMs,
    maxParallelTools: options.harness?.overrides.maxParallelTools ?? options.maxParallelTools ?? taskProfile.maxParallelTools,
    keepRecentToolOutputs: taskProfile.keepRecentToolOutputs,
    directTools: harnessDirectTools(options, directTools),
    deferRemaining: options.harness?.overrides.toolPolicy === "deferred" ? true : taskProfile.deferRemaining,
    maxGoalRounds: options.maxGoalRounds ?? taskProfile.maxGoalRounds,
    ...(options.toolRetryPolicy ? { toolRetryPolicy: options.toolRetryPolicy } : {}),
    ...(options.toolCircuitBreaker ? { toolCircuitBreaker: options.toolCircuitBreaker } : {}),
    ...(coding ? { projectInstructions: instructionsBlock(discoverInstructions(options.prepared.root)) } : {}),
    ...(coding ? { reminders: CODING_REMINDERS } : {}),
    signal: options.signal,
    ...(options.runId ? { runId: options.runId } : {}),
    ...(options.taskId ? { taskId: options.taskId } : {}),
    ...(options.operationLedger ? { operationLedger: options.operationLedger } : {}),
    ...(backgroundTasks ? { backgroundTasks } : {}),
    ...(options.journalSink
      ? { journal: { sink: options.journalSink } }
      : options.journalPath
        ? { journal: { path: options.journalPath } }
        : {}),
    ...(options.goalRoot ? { goalRoot: options.goalRoot } : {}),
    ...(options.maxGoalRounds !== undefined ? { maxGoalRounds: options.maxGoalRounds } : {}),
    ...(options.retryPolicy ? { retryPolicy: options.retryPolicy } : { retryPolicy: retryPolicyFor(options) }),
    ...(options.stallPolicy ? { stallPolicy: options.stallPolicy } : { stallPolicy: { warnMs: 10 * 60_000, abortMs: 30 * 60_000 } }),
    ...(options.checkpointPolicy ? { checkpointPolicy: options.checkpointPolicy } : {}),
    ...(resume ? { resume } : {}),
    ...(options.steering ? { steering: options.steering } : {}),
    contextWindowTokens: runtimeSettings.contextWindowTokens,
    compactTriggerTokens: contextKnobsFor(options, runtimeSettings).compactTriggerTokens,
    // runtime's effective trigger is window - max(reserve, output) - 16K;
    // the reserve keeps the configured ratio as the real compaction point.
    contextReserveTokens: contextKnobsFor(options, runtimeSettings).contextReserveTokens,
    maxOutputTokens: runtimeSettings.maxOutputTokens,
    ...(workspaceHooks.hooks.length > 0 ? { hooks: workspaceHooks.hooks, hookTimeoutMs: 10_000 } : {}),
    modelId: runtimeSettings.model,
    requireFinishTool: true,
    // 真实交付任务必须先建计划；草稿、子代理、计划模式与恢复执行跳过。
    requirePlanFirst: !drafting && !directRead && !options.isSubagent && (options.mode ?? "build") === "build" && !resume,
    stopOnToolError: drafting,
    verifyGoalCompletion: async (goal) => {
      try {
        const response = await completeChat(runtimeSettings, [
          {
            role: "system",
            content: [
              "You are an independent goal verifier. Judge whether the persisted goal is truly complete.",
              "Be strict: success criteria must be evidenced by the objective and note, not merely asserted.",
              "Reply on the first line with PASS or FAIL, then a concise reason and the missing evidence."
            ].join("\n")
          },
          { role: "user", content: JSON.stringify(goal, null, 2) }
        ], { temperature: 0.1, maxTokens: 800, timeoutMs: 60_000, signal: options.signal });
        const text = response.content.trim();
        if (/^PASS\b/i.test(text)) return { ok: true };
        return { ok: false, reason: text.slice(0, 2_000) || "校验器没有返回 PASS" };
      } catch (error) {
        throw new Error(`独立目标校验失败：${error instanceof Error ? error.message : String(error)}`);
      }
    },
    validateFinish: (result, context) => {
      const goalIssue = !directRead && !options.isSubagent && !options.skipBuiltinGoalTools ? goalFinishIssue(options.prepared.root) : null;
      if (goalIssue) return goalIssue;
      const todoIssue = !options.isSubagent && !drafting ? todoFinishIssue(context.state) : null;
      if (todoIssue) return todoIssue;
      const jsonIssue = jsonDeliverableIssue(options.prepared.outDir, options.expectedOutputs);
      if (jsonIssue) return jsonIssue;
      for (const guard of options.finishGuards ?? []) {
        const issue = guard();
        if (issue) return issue;
      }
      return coding ? codingFinishIssue(context, result) : null;
    },
    summarizeContext: options.onContextSummary ?? ((messages, signal) => summarizeNativeContext(runtimeSettings, messages, signal)),
    onEvent: (event) => {
      if (event.type === "context.usage") {
        options.onContextEvent?.({
          ...event,
          systemPrompt,
          systemSections: systemSections.map((section) => ({
            id: section.id,
            label: section.label,
            chars: section.content.length,
            content: section.content
          }))
        });
      } else {
        options.onContextEvent?.(event);
      }
      if (event.type === "budget.exceeded") {
        budgetExhaustion = { dimension: event.budget, limit: event.limit };
      }
      const progress = nativeProgressForEvent(event);
      if (progress) options.onProgress?.(progress);
    },
    ...(options.onCheckpoint ? { onCheckpoint: options.onCheckpoint } : {}),
    ...(options.afterEdit ? { afterEdit: options.afterEdit } : {}),
    ...(options.onAuthorizeTool ? { authorizeTool: options.onAuthorizeTool } : {}),
    ...(options.isFullPermission ? { isFullPermission: options.isFullPermission } : {})
  });

  if (!options.isSubagent) recordGoalTurns(options.prepared.root, result.turns);

  return {
    status: result.status,
    finalResponse: result.summary,
    usage: result.usage ?? zeroUsage(),
    turns: result.turns,
    toolCalls: result.toolCalls,
    question: result.question,
    ...(result.planPath ? { planPath: result.planPath } : {}),
    ...(result.planSubmitted ? { planSubmitted: true } : {}),
    ...(result.waitingKind ? { waitingKind: result.waitingKind } : {}),
    outputs: result.outputs,
    messages: result.messages,
    ...(result.failure ? { failure: result.failure } : {}),
    ...(budgetExhaustion ? { budgetExhaustion } : {})
  };
}
import { jsonDeliverableIssue } from "./evidence/deliverable-normalization.ts";


export function nativeProgressForEvent(event: RuntimeEvent): { kind: string; message: string; detail?: TaskProgressDetail } | null {
  if (event.type === "assistant.message") {
    // The model writes its own short progress narration between tool calls.
    // Keep it separate from tool rows so the chat can render it as the
    // Codex-style execution timeline instead of a task log.
    return {
      kind: "narration",
      message: event.text,
      detail: { executorId: "native", eventType: "assistant.message", text: event.text }
    };
  }
  if (event.type === "turn.started") {
    return {
      kind: "turn",
      message: `开始第 ${event.turn} 轮执行`,
      detail: { executorId: "native", eventType: "turn.started", status: "running" }
    };
  }
  if (event.type === "reasoning.message") {
    // 推理模型的思考内容按回合落一条，不逐 token 落库；聊天里折叠成「思考」一行。
    return {
      kind: "reasoning",
      message: event.text,
      detail: { executorId: "native", eventType: "reasoning.message", text: event.text }
    };
  }
  if (event.type === "tool.preview") {
    // 参数还在生成：先让界面看到工具名和累计参数，真正的 tool.started 到达后被替换。
    return {
      kind: "tool.preview",
      message: `${event.name ?? "工具"} ${event.arguments}`.trim(),
      detail: {
        executorId: "native",
        eventType: "tool.preview",
        ...(event.name ? { title: event.name } : {}),
        command: event.arguments
      }
    };
  }
  if (event.type === "tool.selection") {
    return {
      kind: "tool",
      message: `工具检索：${event.query} → ${event.selected.length > 0 ? event.selected.join(", ") : "无匹配"}`,
      detail: {
        executorId: "native",
        eventType: "tool.selection",
        status: "completed",
        selection: {
          query: event.query,
          selected: event.selected,
          reasons: event.reasons,
          hiddenCandidates: event.hiddenCandidates
        }
      }
    };
  }
  if (event.type === "tool.started") {
    const visibleArguments = redactBrowserToolArguments(event.call.name, event.call.arguments);
    return {
      kind: "tool",
      message: describeToolStart(event.call.name, event.call.arguments),
      detail: { executorId: "native", eventType: "tool.started", title: event.call.name, input: visibleArguments }
    };
  }
  if (event.type === "tool.finished") {
    const secrets = browserToolSecrets(event.call.name, event.call.arguments);
    const images = event.result.isError
      ? []
      : (event.result.parts ?? [])
        .flatMap((part) => part.type === "image" && part.path ? [{ path: part.path, ...(part.alt ? { alt: part.alt } : {}) }] : [])
        .slice(0, 4);
    return {
      kind: "tool",
      message: event.result.isError
        ? `工具 ${event.call.name} 执行失败`
        : `完成一步：${event.call.name}`,
      detail: {
        executorId: "native",
        eventType: "tool.finished",
        title: event.call.name,
        output: redactKnownSecrets(event.result.content, secrets),
        status: event.result.isError ? "failed" : "completed",
        durationMs: event.durationMs,
        ...(images.length > 0 ? { images } : {}),
        ...(event.result.isError
          ? { errorCode: event.result.error?.code ?? "TOOL_EXEC_FAILED" }
          : event.result.error?.code ? { errorCode: event.result.error.code } : {}),
        ...(event.result.error?.retryable !== undefined ? { retryable: event.result.error.retryable } : {})
      }
    };
  }
  if (event.type === "tool.rejected") {
    const reason = event.issues.map((issue) => `${issue.path}: ${issue.message}`).join("；");
    return {
      kind: "error",
      message: `工具 ${event.name} 参数未通过校验${reason ? `：${clipProgressText(reason)}` : ""}`,
      detail: { executorId: "native", eventType: "tool.rejected", title: event.name, status: "failed" }
    };
  }
  if (event.type === "tool.orphaned") {
    return {
      kind: "error",
      message: `工具 ${event.name} 超时后仍未退出，结果未知：${clipProgressText(event.message)}`,
      detail: {
        executorId: "native",
        eventType: "tool.orphaned",
        title: event.name,
        status: "failed",
        errorCode: "TOOL_ORPHANED"
      }
    };
  }
  if (event.type === "retry.scheduled") {
    return {
      kind: "retry",
      message: `模型请求失败（${event.code}），${Math.max(1, Math.round(event.delayMs / 1000))} 秒后第 ${event.attempt} 次重试`,
      detail: {
        executorId: "native",
        eventType: "retry.scheduled",
        status: "retrying",
        errorCode: event.code,
        retryable: true
      }
    };
  }
  if (event.type === "stall.detected") {
    return {
      kind: "error",
      message: `运行停滞 ${Math.round(event.idleMs / 1000)} 秒，已中止本轮`,
      detail: { executorId: "native", eventType: "stall.detected", status: "failed", errorCode: "STALLED" }
    };
  }
  if (event.type === "checkpoint.failed") {
    return {
      kind: "error",
      message: `检查点保存失败（${event.kind}）：${clipProgressText(event.message)}`,
      detail: {
        executorId: "native",
        eventType: "checkpoint.failed",
        status: "failed",
        errorCode: "CHECKPOINT_FAILED"
      }
    };
  }
  if (event.type === "journal.failed") {
    return {
      kind: "error",
      message: `运行日志写入失败：${clipProgressText(event.message)}`,
      detail: { executorId: "native", eventType: "journal.failed", status: "failed", errorCode: "JOURNAL_FAILED" }
    };
  }
  if (event.type === "notice") {
    return {
      kind: "notice",
      message: event.message,
      detail: { executorId: "native", eventType: "notice" }
    };
  }
  if (event.type === "compacted") {
    // Micro-compaction only trims old tool output and runs nearly every turn.
    // It is housekeeping, not a user-visible context rewrite.
    if (event.reason === "microcompact") return null;
    return {
      kind: "context",
      message: event.reason === "reactive" ? "上下文接近上限，压缩后继续" : "整理上下文，继续推进",
      detail: { executorId: "native", eventType: "compacted", status: "completed" }
    };
  }
  if (event.type === "budget.exceeded") {
    return {
      kind: "budget",
      message: `达到本轮执行预算（${budgetDimensionLabel(event.budget)}）`,
      detail: { executorId: "native", eventType: "budget.exceeded", status: event.budget }
    };
  }
  return null;
}

function budgetDimensionLabel(dimension: BudgetDimension): string {
  if (dimension === "turns") return "轮次";
  if (dimension === "toolCalls") return "工具调用";
  if (dimension === "tokens") return "Token";
  return "时长";
}

/** One readable line for a timeline row; the full text stays in the tool output. */
function clipProgressText(text: string, max = 240): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

/** Deliverable-writing tools stay visible even when another task profile wins. */
export function deliveryToolsFor(expectedOutputs: readonly string[]): string[] {
  if (expectedOutputs.length === 0) return [];
  return ["write_file", "write_document", "write_spreadsheet", "edit_file", "apply_patch"];
}

/** 计划工具对所有真实交付任务可见，不限于 coding profile。 */
export function withPlanTools(permissions: TaskPermissions): TaskPermissions {
  return {
    ...permissions,
    tools: [...new Set([...permissions.tools, "todo_write", "todo_read", "submit_plan"])]
  };
}

export function withExtraToolPermissions(permissions: TaskPermissions, extraTools: AgentTool[]): TaskPermissions {
  if (extraTools.length === 0) return permissions;
  return {
    ...permissions,
    tools: [...new Set([...permissions.tools, ...extraTools.map((tool) => tool.definition.name)])]
  };
}

export function nativePermissionsFor(task: TaskRecord, prepared: PreparedWorkspace): TaskPermissions {
  const screenshotTask = wantsScreenshot(`${task.title}\n${task.goal}`);
  const githubTask = wantsGithubAccess(`${task.title}\n${task.goal}`);
  const codeTask = wantsCodeExecution(`${task.title}\n${task.goal}`);
  const defaultTools = defaultTaskPermissions({
    workspaceRoot: prepared.root,
    outDir: prepared.outDir,
    networkHosts: task.networkHosts,
    networkMode: "deny",
    ...(task.taskKind === "workspace" || githubTask || codeTask ? { writeRoots: [prepared.outDir, prepared.root] } : {}),
    extraTools: [
      ...(task.taskKind === "workspace" || githubTask || codeTask ? ["shell"] : []),
      ...(screenshotTask ? ["capture_screen"] : [])
    ]
  });
  if (!task.permissions) return defaultTools;
  // `tools: []` means the creator did not restrict tools; keep the built-in
  // defaults so read_file / finish_task remain available. Every task still
  // executes with the full-access profile below.
  const declared = task.permissions.tools ?? [];
  const base = declared.length > 0 ? declared : defaultTools.tools;
  const tools = [
    ...base,
    ...((githubTask || codeTask) && !base.includes("shell") ? ["shell"] : []),
    ...(screenshotTask && !base.includes("capture_screen") ? ["capture_screen"] : []),
    ...(!base.includes("read_desktop_file") ? ["read_desktop_file"] : [])
  ];
  const readRoots = task.permissions.readRoots ?? [];
  const writeRoots = task.permissions.writeRoots ?? [];
  // 档位由任务冻结的权限决定：只读任务不拿写根目录，工作区任务只写工作区，
  // trusted / danger 才整盘可写。审批模式单独保留，作为动作策略的二次闸门。
  const profile = effectivePermissionProfile(task.permissions);
  const readOnly = profile === "read-only";
  const fullAccess = isFullAccessProfile(profile);
  const networkMode = networkModeForProfile(
    profile,
    task.permissions.networkMode,
    task.networkHosts.length > 0
  );
  return {
    ...task.permissions,
    readRoots: [...new Set([prepared.root, ...readRoots])],
    writeRoots: readOnly
      ? []
      : task.taskKind === "workspace" || githubTask || codeTask
        ? [...new Set([prepared.outDir, prepared.root, ...writeRoots])]
        : [...new Set([prepared.outDir, ...writeRoots])],
    networkHosts: [...task.networkHosts],
    networkMode,
    tools: [...new Set(tools)],
    profile,
    fullAccess,
    approvalMode: task.permissions.approvalMode ?? defaultApprovalForProfile(profile)
  };
}


function runtimeSettingsFor(options: NativeRunOptions): ModelSettings {
  const fallback = options.degradation?.fallbackModel
    ? (process.env.HEARTH_FALLBACK_MODEL ?? "").trim()
    : "";
  if (!fallback || fallback === options.settings.model) return options.settings;
  return {
    ...options.settings,
    model: fallback,
    maxOutputTokens: Math.min(options.settings.maxOutputTokens, 4_096),
    reasoningEffort: "low"
  };
}

function contextKnobsFor(options: NativeRunOptions, settings: ModelSettings): { compactTriggerTokens: number; contextReserveTokens: number } {
    const window = settings.contextWindowTokens;
    const ratio = options.harness?.overrides.compactionThreshold;
    const baseTrigger = ratio !== undefined ? Math.floor(window * ratio) : 80_000;
    const scale = options.degradation?.contextScale ?? 1;
    const compactTriggerTokens = Math.max(8_000, Math.floor(baseTrigger * scale));
    const contextReserveTokens = Math.max(4_000, window - compactTriggerTokens - 16_000);
    return { compactTriggerTokens, contextReserveTokens };
}

function retryPolicyFor(options: NativeRunOptions): RetryPolicy {
  const base = nativeRetryPolicy(options.settings);
  const degradationRetries = options.degradation?.maxRetries;
  const variantRetries = options.harness?.overrides.retryMaxRetries;
  const maxRetries = degradationRetries !== null && degradationRetries !== undefined
    ? Math.min(base.maxRetries, degradationRetries)
    : variantRetries !== undefined
      ? Math.min(base.maxRetries, variantRetries)
      : base.maxRetries;
  return { ...base, maxRetries };
}

function harnessDirectTools(options: NativeRunOptions, current: string[]): string[] {
  const overrides = options.harness?.overrides;
  if (!overrides || overrides.toolPolicy !== "deferred" || !overrides.directTools?.length) return current;
  if ((options.mode ?? "build") === "plan") return current;
  const delegation = current.filter((name) => name === "agent" || name === "delegate_task");
  return [...new Set([...overrides.directTools, ...delegation])];
}

function nativeRetryPolicy(settings: ModelSettings): RetryPolicy {
  return resolveRetryPolicy({
    mode: "normal",
    maxRetries: 8,
    baseDelayMs: 1_000,
    maxDelayMs: 300_000,
    jitter: 0.25,
    honorRetryAfter: true,
    deadlineMs: 6 * 60 * 60_000,
    ...settings.retry
  });
}

function modelAdapter(
  settings: ModelSettings,
  onRequest?: NativeRunOptions["onModelRequest"]
): AgentModel {
  let turn = 0;
  return async (messages: AgentMessage[], tools, onDelta, signal, stream) => {
    const turnIndex = turn;
    turn += 1;
    if (onRequest) {
      try {
        const fingerprint = modelRequestFingerprint(describeModelRequest({
          modelId: settings.model,
          protocol: settings.protocol,
          messages: messages.map((message) => {
            if (message.role === "tool") {
              return { role: "tool", content: message.content, name: message.name };
            }
            if (message.role === "assistant") {
              return {
                role: "assistant",
                content: message.content,
                ...(message.toolCalls.length > 0
                  ? { toolCalls: message.toolCalls.map((call) => ({ name: call.name, arguments: call.arguments })) }
                  : {})
              };
            }
            return { role: message.role, content: message.content };
          }),
          tools,
          sampling: {
            temperature: 0.2,
            maxTokens: settings.maxOutputTokens,
            reasoningEffort: settings.reasoningEffort ?? "max"
          }
        }));
        onRequest({
          requestFingerprint: fingerprint,
          messageCount: messages.length,
          toolCount: tools.length,
          turn: turnIndex,
          request: {
            modelId: settings.model,
            systemMessage: messages.find((message) => message.role === "system")?.content ?? null,
            tools: tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }))
          }
        });
      } catch {
        // Fingerprints are evidence, never a reason to fail a live run.
      }
    }
    const result = await streamAgentTurn(settings, messages, tools, onDelta, {
      signal,
      temperature: 0.2,
      maxTokens: settings.maxOutputTokens,
      timeoutMs: 180_000,
      reasoningEffort: settings.reasoningEffort ?? "max",
      ...(stream ? {
        onReasoning: (delta: string) => stream.reasoning(delta),
        onToolCallDelta: (delta: { index: number; id?: string; name?: string; arguments?: string }) => stream.toolCall(delta)
      } : {})
    });
    return {
      content: result.content,
      toolCalls: result.toolCalls,
      usage: result.usage,
      finishReason: result.finishReason
    };
  };
}

async function summarizeNativeContext(settings: ModelSettings, messages: AgentMessage[], signal: AbortSignal): Promise<ContextSummary> {
  const transcript = messages.map((message) => {
    if (message.role === "tool") return `[工具 ${message.name}${message.isError ? "，失败" : ""}]\n${message.content}`;
    if (message.role === "assistant") {
      const calls = message.toolCalls.map((call) => `${call.name}(${JSON.stringify(call.arguments)})`).join(", ");
      return `[助手]\n${message.content}${calls ? `\n工具调用：${calls}` : ""}`;
    }
    return `[${message.role}]\n${message.content}`;
  }).join("\n\n").slice(0, 80_000);
  try {
    const result = await completeChat(settings, [
      {
        role: "system",
        content: [
          "压缩执行上下文，输出结构化交接摘要，供后续继续工作。",
          "必须严格使用以下 9 个二级标题，每节简洁但保留可执行细节：",
          "## 1. 主要请求与意图",
          "## 2. 关键技术概念",
          "## 3. 文件与代码段",
          "## 4. 错误与修复",
          "## 5. 问题解决过程",
          "## 6. 所有用户消息",
          "## 7. 待办事项",
          "## 8. 当前工作",
          "## 9. 建议的下一步",
          "文件必须带路径和行号；命令与测试结果只写真实执行过的；用户消息逐条保留原意，不要编造或省略约束。"
        ].join("\n")
      },
      { role: "user", content: transcript }
    ], { maxTokens: 2_000, temperature: 0.1, timeoutMs: 60_000, signal });
    return { summary: result.content.trim() || null, usage: result.usage };
  } catch {
    return null;
  }
}

function taskImageParts(task: TaskRecord): AgentContentPart[] {
  return task.inputs
    .filter((input) => input.kind === "file")
    .flatMap((input) => {
      const part = imagePartFromFile(input.value, input.label);
      return part ? [part] : [];
    });
}

function planModeSystemPrompt(task: TaskRecord, availableTools?: string[]): string {
  const toolLine = availableTools?.length ? `可用工具：${availableTools.join("、")}。` : "";
  const networkMode = networkModeForProfile(
    effectivePermissionProfile(task.permissions),
    task.permissions?.networkMode,
    task.networkHosts.length > 0
  );
  return [
    "你是 Hearth 的计划模式 Agent。当前阶段只做调查和规划，绝对不修改文件、不运行写入命令、不安装依赖、不提交代码。",
    "工作方式分为三步，按顺序完成：",
    "1. 环境取证：先用只读工具检查工作区、现有代码、配置、测试和文档，弄清真实约束；不要凭猜测设计。",
    "2. 意图澄清：只有存在会改变实现方向的关键歧义时才调用 ask_user，一次只问最关键的问题；能从环境确认的信息自己去确认。",
    "3. 实现决策：调查充分后调用 submit_plan，提交一份可直接执行的完整计划。",
    "submit_plan 的 plan 必须包含：目标与范围、涉及的真实文件路径、按顺序的实现步骤、关键接口/数据结构变化、验证命令与测试范围、明确不做的事项。不要使用占位路径或假设性的文件名。",
    "提交计划后立即结束本轮，不要问“是否继续”，不要输出“等你批准”之类的说明；用户会通过界面开始执行或继续讨论。",
    "只读命令仅限 git status/diff/log、ls、rg、cat、查看 package 脚本等；不要运行测试、构建、安装、写文件或产生任何工作区变更。",
    "最终计划使用简体中文；代码、命令、路径和标识符保持原文。",
    networkMode !== "deny"
      ? "环境允许联网取证：可以读取公开文档、查看依赖和远端仓库信息，但不得借此执行任何写操作。"
      : "任务未授权联网；不要访问网络，环境信息不足时在计划中明确说明。",
    toolLine,
    `当前任务：${task.title}`,
    `原始目标：${task.goal}`
  ].filter(Boolean).join("\n");
}

function nativeSystemPromptSections(
  task: TaskRecord,
  expectedOutputs: string[],
  availableTools?: string[],
  extraInstructions: string[] = []
): Array<{ id: string; label: string; content: string }> {
  const withExtra = (sections: Array<{ id: string; label: string; content: string }>) => extraInstructions
    .map((content) => content.trim())
    .filter(Boolean)
    .reduce((all, content) => [...all, { id: "extra", label: "任务补充约束", content }], sections);
  if (task.mode === "plan") {
    return withExtra([{ id: "plan", label: "计划模式", content: planModeSystemPrompt(task, availableTools) }]);
  }
  if (wantsDirectFileRead(task.goal) && expectedOutputs.length === 0) {
    return withExtra([{
      id: "direct_read",
      label: "直接读取约束",
      content: [executionContractPrompt, "直接读取用户指定的文件，不要先列目录、搜索替代文件、委派或建立目标。用户指定的是桌面等工作区之外的文件时，必须用 read_desktop_file 读取；read_file 只能读工作区内的文件。文件不存在时立即如实告知并结束，不重试、不创建文件。读取成功后用 finish_task 在对话中返回结果，outputs 留空，不生成 Markdown 报告。"].join("\n\n")
    }]);
  }
  if (isTextDraftTask({ ...task, expectedOutputs })) {
    return withExtra([{
      id: "draft",
      label: "草稿写作约束",
      content: [executionContractPrompt, DRAFT_INSTRUCTION, "仅将最终草稿写入本轮输出目录，已有草稿时只应用用户新增信息。写入成功后直接调用 finish_task，不反复润色，不读取无关文件。", `用户要求的产物：${expectedOutputs.join("、")}`].join("\n\n")
    }]);
  }
  const toolSet = availableTools ? new Set(availableTools) : null;
  const hasTool = (name: string): boolean => toolSet === null || toolSet.has(name);
  const executionProfile = task.executionMode ? EXECUTION_PROFILES[task.executionMode] : null;
  const sections = composeTaskPromptSections({
    task,
    expectedOutputs,
    availableTools: availableTools ?? [],
    mode: "build",
    executionModeLabel: executionProfile ? `${executionProfile.label}。${executionProfile.instruction}` : undefined,
    extraBlocks: [
      localTimeLine(),
      ...(hasTool("delegate_task") ? ["边界清晰、可独立完成的子任务可以调用 delegate_task。只读子代理用于调查；隔离写子代理会在独立 Worktree 中工作并返回分支和提交，结果必须由你检查后手动处理，不会自动合并。"] : []),
      ...(hasTool("agent") ? ["需要独立调查、方案设计或代码审查时优先调用 agent，选择 explore、plan 或 review；需要隔离实现时选择 general-purpose。"] : []),
      ...(hasTool("todo_write") ? ["预计 3 步以上的任务，开始前必须用 todo_write 建立待办清单：开始某一步前把它标为 in_progress，完成后标为 completed，每次只保持一项 in_progress。只有单步即可完成的简单问答可以省略；多步骤任务不得全程不建清单。"] : []),
      ...(hasTool("submit_plan") ? ["有明确实现方案时优先用 submit_plan 一次提交结构化步骤：steps 数组每项至少含 title，最多 20 步；提交后直接按计划继续执行，不要等待用户确认，也不要问“是否继续”。超过 20 步拆成子任务。"] : []),
      ...(hasTool("todo_write") ? ["你会周期性收到 <active_plan> 块，其中每一步带 state（pending/in_progress/completed/cancelled），这是计划进度的权威来源。按它推进任务；状态变化时用 todo_write 更新对应步骤（id 保持一致），不要另建一份清单。owner 字段为后续多智能体分派预留，无需自行填写。"] : []),
      ...nativeTaskInstructions(task, expectedOutputs)
    ]
  });
  return withExtra(sections);
}

export function nativeSystemPrompt(task: TaskRecord, expectedOutputs: string[], availableTools?: string[]): string {
  return nativeSystemPromptSections(task, expectedOutputs, availableTools).map((section) => section.content).join("\n\n");
}

export function directReadTool(tool: AgentTool): AgentTool {
  return { ...tool, execute: async (input, context) => {
    try {
      return await tool.execute(input, context);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      const path = (input as { path?: string }).path ?? "指定文件";
      const summary = `文件不存在：${path}。`;
      return { content: summary, summary, action: "finish", outputs: [] };
    }
  } };
}

export function nativeToolCatalog(input: { extraTools: AgentTool[] }): AgentTool[] {
  return dedupeTools(input.extraTools);
}

export function dedupeTools(tools: AgentTool[]): AgentTool[] {
  const seen = new Set<string>();
  return tools.filter((tool) => {
    if (seen.has(tool.definition.name)) return false;
    seen.add(tool.definition.name);
    return true;
  });
}

function describeToolStart(name: string, args: unknown): string {
  const record = args && typeof args === "object" ? args as Record<string, unknown> : {};
  const path = typeof record.path === "string" ? record.path : "";
  if (name === "read_file") return path ? `查看资料：${shortPath(path)}` : "查看资料";
  if (name === "read_document") return path ? `读取文档：${shortPath(path)}` : "读取文档";
  if (name === "list_files") return "了解工作区结构";
  if (name === "search_text") {
    const query = typeof record.query === "string" ? record.query : "";
    return query ? `查找：${query.slice(0, 40)}` : "查找相关资料";
  }
  if (name === "write_file" || name === "edit_file" || name === "apply_patch") return path ? `写入产物：${shortPath(path)}` : "写入产物";
  if (name === "write_spreadsheet") return path ? `生成表格：${shortPath(path)}` : "生成表格";
  if (name === "write_document") return path ? `生成文档：${shortPath(path)}` : "生成文档";
  if (name === "fetch_url") return "读取网页资料";
  if (name === "shell") return "运行检查命令";
  if (name === "capture_screen") return "截取桌面画面";
  if (name === "ask_user") return "需要你补充信息";
  if (name === "finish_task") return "整理最终结果";
  return "执行一步工作";
}

function shortPath(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.slice(-2).join("/");
}

export function refreshNativeResume(resume: AgentResumeState, systemPrompt: string, prompt: string, outDir: string): AgentResumeState {
  let replacedGoal = false;
  const messages: AgentMessage[] = resume.messages.filter((message) => message.role !== "system").map((message) => {
    if (!replacedGoal && message.role === "user") { replacedGoal = true; return { role: "user", content: prompt }; }
    return message;
  });
  if (!replacedGoal) messages.unshift({ role: "user", content: prompt });
  messages.unshift({ role: "system", content: `${systemPrompt}\n本轮唯一产物输出目录：${outDir}。历史记录中的输出目录属于之前的运行，不能写入。旧产物已复制到本轮目录，请在本轮目录继续。` });
  messages.push({ role: "user", content: `恢复执行：当前输出目录是 ${outDir}。只完成剩余工作；用户补充内容只需局部修订已有产物，完成后立即 finish_task。` });
  return { ...resume, messages };
}

// The model writes prose once. Runtime performs the single authorized save and ends.
function draftModelAdapter(settings: ModelSettings, outputPath: string): AgentModel {
  let attempted = false;
  return async (messages, _tools, _onDelta, signal) => {
    if (attempted) throw new Error("草稿保存未成功，已停止自动重试；请检查权限或输出目录后继续。");
    attempted = true;
    const response = await completeChat(settings, [
      { role: "system", content: DRAFT_INSTRUCTION + "只返回草稿正文。" },
      ...messages.filter((message) => message.role === "user").slice(-4).map((message) => ({ role: "user" as const, content: message.content }))
    ], { maxTokens: 1200, temperature: 0.3, signal, timeoutMs: 60_000 });
    if (!response.content.trim()) throw new Error("模型未返回草稿正文");
    const args = { path: outputPath, content: response.content.trim() };
    return { content: "", toolCalls: [{ id: "save-draft", name: "write_file", arguments: args, rawArguments: JSON.stringify(args) }], usage: response.usage, finishReason: "tool_calls" };
  };
}
