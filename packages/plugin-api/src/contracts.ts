/**
 * Shared public contracts for the Hearth plugin system.
 *
 * This package is intentionally dependency-free. Host runtimes and the web UI
 * can consume the same JSON-compatible shapes without importing Cordis, Fastify
 * or server implementation modules.
 */

export const HEARTH_PLUGIN_API_VERSION = "hearth.plugin/v1" as const;
export type HearthPluginApiVersion = typeof HEARTH_PLUGIN_API_VERSION;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };
export type JsonSchema = Record<string, unknown>;

export const PLUGIN_STATES = [
  "pending",
  "loading",
  "active",
  "updating",
  "failed",
  "unloading",
  "disposed"
] as const;
export type PluginState = (typeof PLUGIN_STATES)[number];

export const PLUGIN_TYPES = ["declarative", "worker", "host"] as const;
export type PluginType = (typeof PLUGIN_TYPES)[number];

export const PLUGIN_ACTIVATION_RESULTS = ["active", "degraded", "rejected", "restart-required"] as const;
export type PluginActivationResult = (typeof PLUGIN_ACTIVATION_RESULTS)[number];

export const PLUGIN_RISK_LEVELS = ["low", "medium", "high", "critical"] as const;
export type PluginRiskLevel = (typeof PLUGIN_RISK_LEVELS)[number];

export const HEARTH_MODE_STANDARD = "standard" as const;
export const HEARTH_MODE_CREATION = "creation" as const;
export type BuiltinModeId = typeof HEARTH_MODE_STANDARD | typeof HEARTH_MODE_CREATION;
/** Mode contribution id selected for a conversation; defaults to `standard`. */
export type CapabilityMode = string;

export interface ModeToolPolicyV1 {
  /** Tool names the mode exposes; `null` means every contributed tool. */
  include: string[] | null;
  /** Tool names the mode hides even when included by the base surface. */
  exclude: string[];
}

/**
 * A capability mode (standard / creation / third-party) declared by a plugin.
 *
 * Modes are contributions, not host switches: the run surface and prompt
 * sections are filtered from the mode the conversation selected.
 */
export interface ModeContributionV1 {
  id: string;
  displayName: string;
  description: string;
  /** Prompt section ids included for this mode; `null` means every section. */
  promptSectionIds: string[] | null;
  toolPolicy: ModeToolPolicyV1;
  /** The mode allows the agent to change the plugin profile itself. */
  selfModification: boolean;
  riskLevel: PluginRiskLevel;
}

/** JSON-safe manifest declaration for a mode contribution. */
export interface ModeDescriptorV1 {
  id: string;
  displayName: string;
  description: string;
  selfModification: boolean;
  riskLevel: PluginRiskLevel;
}

export const PLUGIN_OPERATION_PHASES = ["started", "settled", "unknown"] as const;
export type PluginOperationPhase = (typeof PLUGIN_OPERATION_PHASES)[number];

export const PLUGIN_OPERATION_APPLICATIONS = [
  "applied",
  "restart-required",
  "overridden",
  "failed",
  "cancelled"
] as const;
export type PluginOperationApplication = (typeof PLUGIN_OPERATION_APPLICATIONS)[number];

export const PLUGIN_DIAGNOSTIC_SEVERITIES = ["info", "warning", "error", "fatal"] as const;
export type PluginDiagnosticSeverity = (typeof PLUGIN_DIAGNOSTIC_SEVERITIES)[number];

export const PLUGIN_EFFECT_KINDS = [
  "none",
  "read",
  "write",
  "network",
  "process",
  "secret",
  "external-side-effect"
] as const;
export type PluginEffectKind = (typeof PLUGIN_EFFECT_KINDS)[number];

export const HEARTH_SERVICE_IDS = [
  "hearth.tools",
  "hearth.models",
  "hearth.executors",
  "hearth.prompts",
  "hearth.context",
  "hearth.memory",
  "hearth.skills",
  "hearth.mcp",
  "hearth.browser",
  "hearth.library",
  "hearth.jobs",
  "hearth.tasks",
  "hearth.triggers",
  "hearth.workflows",
  "hearth.routes",
  "hearth.ui",
  "hearth.diagnostics"
] as const;
export type HearthServiceId = (typeof HEARTH_SERVICE_IDS)[number];

/** Kernel-owned capabilities may be consumed by plugins but cannot be replaced. */
export const KERNEL_CAPABILITIES = [
  "event-ledger",
  "task-persistence",
  "operation-ledger",
  "checkpoint-recovery",
  "task-lease",
  "epoch-fencing",
  "approval",
  "effect-ledger",
  "reconcile",
  "cancellation",
  "pause",
  "budget",
  "subagent-cleanup",
  "handoff",
  "secret-store",
  "plugin-manager",
  "generation-publisher"
] as const;
export type KernelCapability = (typeof KERNEL_CAPABILITIES)[number];

export const UI_SLOTS = [
  "shell.nav.main",
  "shell.nav.footer",
  "shell.page.main",
  "settings.tabs",
  "settings.sections",
  "chat.composer.actions",
  "chat.tool.views",
  "chat.message.cards",
  "library.views",
  "schedule.trigger.forms",
  "diagnostics.sections"
] as const;
export type UiSlot = (typeof UI_SLOTS)[number];

export const HOST_RENDERERS = [
  "form",
  "table",
  "remote-table",
  "workflow",
  "tool-result",
  "diagnostic-list",
  "empty-state"
] as const;
export type HostRenderer = (typeof HOST_RENDERERS)[number];

/** Host-owned React components that trusted first-party plugins may reference. */
export const TRUSTED_LOCAL_COMPONENTS = [
  "status-summary",
  "metric-grid",
  "quick-link"
] as const;
export type TrustedLocalComponent = (typeof TRUSTED_LOCAL_COMPONENTS)[number];

export function isTrustedLocalComponent(value: string | null | undefined): value is TrustedLocalComponent {
  return typeof value === "string" && (TRUSTED_LOCAL_COMPONENTS as readonly string[]).includes(value);
}

export interface PluginDiagnosticV1 {
  code: string;
  severity: PluginDiagnosticSeverity;
  pluginId: string | null;
  generationId: string | null;
  stage: string;
  message: string;
  details: JsonObject;
  repairAction: string | null;
  nextStep: string | null;
}

export interface ServiceMethodContractV1 {
  name: string;
  signature: string;
  requestSchema: JsonSchema;
  resultSchema: JsonSchema;
}

export interface ServiceDefinitionV1 {
  id: string;
  displayName: string;
  version: string;
  methods: ServiceMethodContractV1[];
  effect: PluginEffectKind;
  defaultTimeoutMs: number;
  cancellation: "abort-signal" | "none";
  compatibility: {
    minApiVersion: HearthPluginApiVersion;
    deprecatedSince: string | null;
  };
  kernelOwned: boolean;
}

export interface ServiceDependencyV1 {
  serviceId: string;
  versionRange: string;
  optional: boolean;
}

export interface ServiceProvisionDeclarationV1 {
  definitionId: string;
  version: string;
  priority: number;
}

export interface ServiceProviderRecordV1 {
  providerId: string;
  pluginId: string;
  generationId: string;
  definitionId: string;
  version: string;
  priority: number;
  health: ProviderHealthV1 | null;
}

export interface ProviderHealthV1 {
  status: "healthy" | "degraded" | "unhealthy";
  checkedAt: string;
  latencyMs: number | null;
  message: string | null;
}

export interface ServiceProviderContributionV1<T = unknown> {
  definition: ServiceDefinitionV1;
  providerId: string;
  priority: number;
  implementation: T;
  healthCheck?: () => Promise<ProviderHealthV1>;
}

export interface ToolDescriptorV1 {
  name: string;
  description: string;
  parameters: JsonSchema;
  effect: PluginEffectKind;
  /** Dynamic effect classification for argument-dependent tools such as shell. */
  effectForArgs?: (argumentsValue: unknown) => PluginEffectKind;
  /**
   * Runtime availability of a contributed tool.
   *
   * Evaluated when a run's tool surface is built, so a plugin whose backing
   * setting is off (or whose tool only applies to goals, web research or a
   * selected MCP server) does not advertise the tool. Never serialized into a
   * generation manifest.
   */
  enabled?: (surface: RunSurfaceV1) => boolean;
  /**
   * Tool needs run-scoped host data (task record, goal, context pack, MCP
   * selection). Probes skip it instead of calling without that scope.
   */
  requiresRunScope?: boolean;
  idempotency: "required" | "supported" | "not-supported" | "none";
  resources: string[];
  approval: "never" | "policy" | "always";
  timeoutMs: number;
  audited: boolean;
}

/** Facts about the run that decide which contributed tools are visible. */
export interface RunSurfaceV1 {
  taskId: string | null;
  taskKind: string;
  taskTitle: string;
  taskGoal: string;
  goalId: string | null;
  contextPackId: string | null;
  mcpServerIds: string[];
  networkHosts: string[];
  mode: "build" | "plan";
  executorId: string | null;
}

export interface ToolCallContextV1 {
  taskId: string | null;
  runId: string | null;
  generationId: string;
  signal: AbortSignal;
  workspaceRoot: string;
  outDir: string;
  goalRoot: string | null;
  fullAccess: boolean;
  mode: "build" | "plan";
  permissions: {
    readRoots: readonly string[];
    writeRoots: readonly string[];
    networkHosts: readonly string[];
    tools: readonly string[];
    approvalMode: string;
    networkMode: string;
    fullAccess: boolean;
  };
}

export interface ToolResultV1 {
  content: string;
  isError?: boolean;
  metadata?: JsonObject;
  error?: {
    code: string;
    detail?: JsonObject;
  };
}

export interface ContributionProbeContextV1 {
  generationId: string;
  pluginId: string;
  config: JsonObject;
  signal: AbortSignal;
  dryRun: boolean;
}

export interface ContributionProbeResultV1 {
  ok: boolean;
  message: string;
  details?: JsonObject;
}

export interface RuntimeToolContributionV1 {
  descriptor: ToolDescriptorV1;
  execute(input: unknown, context: ToolCallContextV1): Promise<ToolResultV1>;
  /** Safe smoke call used by plugin probes. Write-capable tools should provide this. */
  probe?(context: ContributionProbeContextV1): Promise<ContributionProbeResultV1>;
}

/** JSON facts handed to a run-scoped tool factory. */
export interface RunToolFactoryContextV1 {
  generationId: string;
  runId: string;
  taskId: string;
  task: JsonObject;
  outDir: string;
  goalId: string | null;
  mode: "build" | "plan";
  executorId: string;
  agentMode: "single" | "team";
  mcpServerIds: string[];
  signal: AbortSignal;
}

/**
 * Contribution whose tool set depends on the run rather than the generation.
 *
 * Used for capabilities whose availability is decided per task (goal tools,
 * task-selected MCP servers, background jobs). The manifest only declares the
 * factory id; the host materializes tools at run start.
 */
export interface RunToolContributionV1 {
  id: string;
  description: string;
  create(context: RunToolFactoryContextV1): RuntimeToolContributionV1[] | Promise<RuntimeToolContributionV1[]>;
}

/** JSON-safe manifest declaration for a run-scoped tool factory. */
export interface RunToolDescriptorV1 {
  id: string;
  description: string;
}

export interface ModelContributionV1 {
  id: string;
  provider: string;
  model: string;
  protocols: string[];
  capabilities: string[];
  /** Performs a minimal provider request without consuming user task state. */
  probe?(context: ContributionProbeContextV1): Promise<ContributionProbeResultV1>;
}

export interface ExecutorAvailabilityContextV1 {
  generationId: string;
  taskId: string;
  taskTitle: string;
  taskGoal: string;
  taskKind: string;
  mode: "build" | "plan";
  protocols: string[];
}

export interface ExecutorToolCallV1 {
  name: string;
  arguments: unknown;
  callId?: string;
}

export interface ExecutorRunContextV1 {
  generationId: string;
  taskId: string;
  runId: string;
  title: string;
  goal: string;
  taskKind: string;
  mode: "build" | "plan";
  workspaceRoot: string;
  outDir: string;
  prompt: string;
  resumePrompt: string | null;
  resume: unknown | null;
  budget: JsonObject;
  permissions: {
    readRoots: string[];
    writeRoots: string[];
    networkHosts: string[];
    tools: string[];
  };
  tools: Array<{ definition: ToolDescriptorV1 }>;
  promptSections: string[];
  signal: AbortSignal;
  callTool(call: ExecutorToolCallV1): Promise<ToolResultV1>;
  onProgress(event: { kind: string; message: string; detail?: JsonObject }): void;
}

export interface ExecutorRunResultV1 {
  status: "completed" | "waiting_input" | "failed" | "cancelled" | "budget_exceeded";
  finalResponse: string;
  usage: JsonObject | null;
  turns?: number;
  toolCalls?: number;
  threadId?: string | null;
  label?: string;
  question?: string | null;
  planPath?: string | null;
  planMarkdown?: string | null;
  planSubmitted?: boolean;
  waitingKind?: "plan_approval" | "needs_input";
  resume?: unknown;
  failure?: JsonObject;
  budgetExhaustion?: JsonObject;
  team?: JsonObject;
}

export interface ExecutorContributionV1 {
  id: string;
  displayName: string;
  description: string;
  supportsResume: boolean;
  capabilities: string[];
  /** Model protocols this executor can consume, declared by the provider. */
  protocols?: string[];
  health: ProviderHealthV1 | null;
  /** Availability is evaluated against the pinned task generation. */
  canRun?(context: ExecutorAvailabilityContextV1): { ok: boolean; reason?: string };
  /** Executes through the host boundary. Tool calls must use context.callTool. */
  execute?(context: ExecutorRunContextV1): Promise<ExecutorRunResultV1>;
  resume?(context: ExecutorRunContextV1 & { resume: unknown }): Promise<ExecutorRunResultV1>;
  /** Starts an executor in probe mode and verifies the adapter boundary. */
  probe?(context: ContributionProbeContextV1): Promise<ContributionProbeResultV1>;
}

export interface PromptSectionContributionV1 {
  id: string;
  title: string;
  priority: number;
  scope: "global" | "chat" | "task" | "plan" | "goal";
  characterBudget: number;
  dependsOn: string[];
  compose(input: PromptComposeInputV1): string | Promise<string>;
}

export interface PromptComposeInputV1 {
  generationId: string;
  taskId: string | null;
  conversationId: string | null;
  workspaceRoot: string | null;
  values: Readonly<Record<string, string>>;
}

export interface RouteRequestV1 {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
}

export interface RouteResponseV1 {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface RouteContributionV1 {
  id: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  permissions: string[];
  handler(request: RouteRequestV1): Promise<RouteResponseV1>;
  probe?(context: ContributionProbeContextV1): Promise<ContributionProbeResultV1>;
}

export interface TriggerContributionV1 {
  id: string;
  kind: "cron" | "event" | "webhook" | "file-change" | "manual";
  displayName: string;
  configSchema: JsonSchema;
  dryRun(config: JsonObject): Promise<{
    valid: boolean;
    nextRuns: string[];
    diagnostics: PluginDiagnosticV1[];
  }>;
}

export type WorkflowStepKind = "tool" | "service" | "agent" | "condition" | "transform" | "delay" | "notify";

export interface WorkflowStepV1 {
  id: string;
  kind: WorkflowStepKind;
  config: JsonObject;
  dependsOn: string[];
  timeoutMs: number;
  retries: number;
  concurrencyKey: string | null;
  idempotencyKey: string | null;
  /** Missed windows may be skipped or collapsed into one run; catch-up is rejected. */
  missedRun: "skip" | "run-once";
}

export interface WorkflowContributionV1 {
  id: string;
  displayName: string;
  /** Trigger kinds allowed to start this workflow. Omitted means every kind. */
  runOn?: Array<TriggerContributionV1["kind"]>;
  steps: WorkflowStepV1[];
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  run(input: JsonObject, context: {
    generationId: string;
    signal: AbortSignal;
    dryRun: boolean;
  }): Promise<JsonObject>;
}

export interface UiActionV1 {
  id: string;
  label: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  confirmText: string | null;
}

export interface UiContributionV1 {
  id: string;
  slot: UiSlot;
  priority: number;
  title: string;
  icon: string | null;
  visibleWhen: JsonObject | null;
  renderer: HostRenderer | "trusted-local-component";
  component: string | null;
  props: JsonObject;
  actions: UiActionV1[];
  permission: string | null;
}

export interface KernelServiceImplementationV1 {
  readonly ready?: boolean;
  list?(input?: unknown): Promise<unknown> | unknown;
  get?(input: unknown): Promise<unknown> | unknown;
  invoke?(input: unknown, context?: { signal?: AbortSignal }): Promise<unknown> | unknown;
  compose?(input: unknown, context?: { signal?: AbortSignal }): Promise<unknown> | unknown;
  [method: string]: unknown;
}

export interface PluginContributionDescriptorsV1 {
  tools: ToolDescriptorV1[];
  runTools: RunToolDescriptorV1[];
  modes: ModeDescriptorV1[];
  models: ModelContributionV1[];
  executors: ExecutorContributionV1[];
  prompts: Array<Omit<PromptSectionContributionV1, "compose">>;
  routes: Array<Omit<RouteContributionV1, "handler">>;
  ui: UiContributionV1[];
  triggers: Array<Omit<TriggerContributionV1, "dryRun">>;
  workflows: Array<Omit<WorkflowContributionV1, "run">>;
}

export interface PluginStateStoreV1 {
  get<T extends JsonValue>(key: string, fallback: T): Promise<T>;
  set(key: string, value: JsonValue): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export interface PluginSecretStoreV1 {
  has(name: string): Promise<boolean>;
  get(name: string): Promise<string | null>;
}

export interface PluginLoggerV1 {
  debug(message: string, details?: JsonObject): void;
  info(message: string, details?: JsonObject): void;
  warn(message: string, details?: JsonObject): void;
  error(message: string, details?: JsonObject): void;
}

export type HearthDisposable = () => void | Promise<void>;
export type HearthEffectSetup = () => HearthDisposable | void | Promise<HearthDisposable | void>;

export interface SubscriptionOptionsV1 {
  prepend?: boolean;
}

/**
 * Typed wrapper applied to a Hearth service read inside a plugin subtree.
 *
 * The host never hands out the raw Cordis, Fastify, HearthStore or scheduler
 * objects; a plugin can only wrap the service value it is already allowed to
 * inject. The wrapper must return an object with the same method surface.
 */
export interface HearthServiceInterceptorV1<T = unknown> {
  intercept(implementation: T, scope: { pluginId: string; generationId: string }): T;
}

export interface HearthServiceScopeV1 {
  pluginId: string;
  generationId: string;
}

export interface HearthPluginContext {
  readonly pluginId: string;
  readonly generationId: string;
  readonly config: Readonly<JsonObject>;
  readonly signal: AbortSignal;
  effect(setup: HearthEffectSetup, label?: string): HearthDisposable;
  on(event: string, listener: (...args: unknown[]) => unknown, options?: SubscriptionOptionsV1): HearthDisposable;
  emit(event: string, ...args: unknown[]): void;
  parallel(event: string, ...args: unknown[]): Promise<void>;
  serial<T = unknown>(event: string, ...args: unknown[]): Promise<T | undefined>;
  bail<T = unknown>(event: string, ...args: unknown[]): T | undefined;
  waterfall<T>(event: string, ...args: unknown[]): T;
  inject<T = unknown>(serviceId: string): T;
  provide<T = unknown>(provider: ServiceProviderContributionV1<T>): void;
  /**
   * Create a child context with a private service realm for one Hearth service.
   *
   * Reads, writes and provisions of the service beneath the returned context
   * resolve against a fresh realm, so a plugin can own an independent provider
   * without colliding with the host provider or with sibling plugins.
   */
  isolate(serviceId: string): HearthPluginContext;
  /**
   * Create a child context whose reads of one Hearth service pass through a
   * typed wrapper. The wrapper also applies to components mounted through the
   * returned context, and never exposes host internals.
   */
  intercept<T = unknown>(serviceId: string, interceptor: HearthServiceInterceptorV1<T>): HearthPluginContext;
  use(plugin: RuntimePluginComponentV1, config?: JsonObject): HearthPluginHandleV1;
  state: PluginStateStoreV1;
  secrets: PluginSecretStoreV1;
  diagnostics: {
    report(diagnostic: Omit<PluginDiagnosticV1, "pluginId" | "generationId">): void;
  };
  logger: PluginLoggerV1;
  tools: { register(contribution: RuntimeToolContributionV1): HearthDisposable };
  runTools: { register(contribution: RunToolContributionV1): HearthDisposable };
  modes: { register(contribution: ModeContributionV1): HearthDisposable };
  models: { register(contribution: ModelContributionV1): HearthDisposable };
  executors: { register(contribution: ExecutorContributionV1): HearthDisposable };
  prompts: { register(contribution: PromptSectionContributionV1): HearthDisposable };
  routes: { register(contribution: RouteContributionV1): HearthDisposable };
  triggers: { register(contribution: TriggerContributionV1): HearthDisposable };
  workflows: { register(contribution: WorkflowContributionV1): HearthDisposable };
  ui: { register(contribution: UiContributionV1): HearthDisposable };
}

export type RuntimePluginComponentV1 = (
  context: HearthPluginContext,
  config: JsonObject
) => HearthDisposable | void | Promise<HearthDisposable | void>;

export interface HearthPluginHandleV1 {
  readonly pluginId: string;
  readonly generationId: string;
  readonly state: PluginState;
  /** Ordered lifecycle transitions observed since mount. */
  readonly states: readonly PluginState[];
  readonly diagnostics: readonly PluginDiagnosticV1[];
  ready: Promise<void>;
  dispose(): Promise<void>;
}

export interface RuntimeContributionSnapshotV1 {
  tools: ToolDescriptorV1[];
  runTools: RunToolDescriptorV1[];
  modes: ModeDescriptorV1[];
  models: ModelContributionV1[];
  executors: ExecutorContributionV1[];
  prompts: Array<Omit<PromptSectionContributionV1, "compose">>;
  routes: Array<Omit<RouteContributionV1, "handler">>;
  ui: UiContributionV1[];
  triggers: Array<Omit<TriggerContributionV1, "dryRun">>;
  workflows: Array<Omit<WorkflowContributionV1, "run">>;
  providers: ServiceProviderRecordV1[];
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value !== "object") return false;
  return Object.values(value as Record<string, unknown>).every(isJsonValue);
}

export function isHearthServiceId(value: string): value is HearthServiceId {
  return (HEARTH_SERVICE_IDS as readonly string[]).includes(value);
}

export function isUiSlot(value: string): value is UiSlot {
  return (UI_SLOTS as readonly string[]).includes(value);
}

export function pluginDiagnostic(
  input: Omit<PluginDiagnosticV1, "details" | "repairAction" | "nextStep"> &
    Partial<Pick<PluginDiagnosticV1, "details" | "repairAction" | "nextStep">>
): PluginDiagnosticV1 {
  return {
    ...input,
    details: input.details ?? {},
    repairAction: input.repairAction ?? null,
    nextStep: input.nextStep ?? null
  };
}
