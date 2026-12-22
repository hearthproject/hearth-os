---
title: 插件 API 参考
description: Hearth 插件契约的当前取值：manifest、HearthPluginContext、贡献类型、generation、operation、诊断码与 HTTP 入口。
---

# 插件 API 参考

本页是 `@hearth/plugin-api` 当前版本（`hearth.plugin/v1`）的取值表，供插件作者与集成方核对。类型定义以 `packages/plugin-api/src/contracts.ts`、`manifest.ts`、`generation.ts` 为准。

## 1. 版本与包

| 项 | 值 |
|---|---|
| API 版本 | `hearth.plugin/v1`（`HEARTH_PLUGIN_API_VERSION`） |
| 包 | `@hearth/plugin-api`（无依赖，纯类型与 JSON 常量） |
| 运行时 | `@hearth/plugin-runtime`（Cordis Fiber 适配） |
| 管理 | `@hearth/plugin-manager`（编译 profile、generation、operation） |
| 宿主 | `apps/server/src/plugin-host.ts` 与 `plugin-host-mount.ts` |

## 2. 常量

### 插件状态 `PluginState`

`pending`、`loading`、`active`、`updating`、`failed`、`unloading`、`disposed`

### 插件类型 `PluginType`

`declarative`、`worker`、`host`

未实现的历史类型（`mcp`、`ui`）已移除：声明它们会在 manifest 校验阶段得到 `INVALID_PLUGIN_TYPE`。需要界面或 MCP 能力时，用 `declarative` 贡献或带入口的 `host`/`worker` 插件。

### 激活结果 `PluginActivationResult`

`active`（全部满足）、`degraded`（可选失败仍可用）、`rejected`（必需失败或硬冲突）、`restart-required`（需重启替换）

### 风险等级 `PluginRiskLevel`

`low`、`medium`、`high`、`critical`

### 副作用 `PluginEffectKind`

`none`、`read`、`write`、`network`、`process`、`secret`、`external-side-effect`

### 操作阶段与结果

- `PluginOperationPhase`：`started`、`settled`、`unknown`
- `PluginOperationApplication`：`applied`、`restart-required`、`overridden`、`failed`、`cancelled`
- `PluginDiagnosticSeverity`：`info`、`warning`、`error`、`fatal`

### Hearth Service ID `HearthServiceId`

`hearth.tools`、`hearth.models`、`hearth.executors`、`hearth.prompts`、`hearth.context`、`hearth.memory`、`hearth.skills`、`hearth.mcp`、`hearth.browser`、`hearth.library`、`hearth.jobs`、`hearth.tasks`、`hearth.triggers`、`hearth.workflows`、`hearth.routes`、`hearth.ui`、`hearth.diagnostics`

### 内核能力 `KernelCapability`

`event-ledger`、`task-persistence`、`operation-ledger`、`checkpoint-recovery`、`task-lease`、`epoch-fencing`、`approval`、`effect-ledger`、`reconcile`、`cancellation`、`pause`、`budget`、`subagent-cleanup`、`handoff`、`secret-store`、`plugin-manager`、`generation-publisher`

内核能力不可替换；插件只能消费。

### UI slot `UiSlot`

`shell.nav.main`、`shell.nav.footer`、`shell.page.main`、`settings.tabs`、`settings.sections`、`chat.composer.actions`、`chat.tool.views`、`chat.message.cards`、`library.views`、`schedule.trigger.forms`、`diagnostics.sections`

### 宿主 renderer `HostRenderer`

`form`、`table`、`remote-table`、`workflow`、`tool-result`、`diagnostic-list`、`empty-state`

### 受信本地组件 `TrustedLocalComponent`

`status-summary`、`metric-grid`、`quick-link`

### 模式

- 第一方模式 id：`standard`、`creation`
- 模式设置：会话 `capabilityMode`，任务列 `capability_mode`，默认 `standard`
- 同一任务自动自改上限：3 次

## 3. Manifest

| 字段 | 类型 | 说明 |
|---|---|---|
| `apiVersion` | `"hearth.plugin/v1"` | 必须精确匹配 |
| `id` | `string` | 小写 id，全局唯一 |
| `name`、`description` | `string` | 展示用 |
| `version` | `string` | `x.y.z[-prerelease]` |
| `hearthCompatibility` | `string` | 版本区间 |
| `platform` | `{ os, arch, nodeRange }` | 激活平台约束 |
| `source` | `PluginSourceV1` | `kind` 为 `npm`、`git`、`tarball`、`local`、`builtin` |
| `pluginType` | `PluginType` | 入口形态 |
| `entry` | `string \| null` | 入口文件；`worker` 必需 |
| `services` | `{ requires, optional, provides }` | Service 依赖与声明，`provides` 用 `definitionId + version + priority` |
| `configSchema` | `JsonSchema` | entry 配置校验 |
| `permissions` | `PluginPermissionsV1` | 文件、网络、secret、进程、构建脚本、宿主代码、跨版本豁免 |
| `contributions` | `PluginContributionDescriptorsV1` | 声明的贡献（probe 依据） |
| `stateNamespace` | `string \| null` | 状态命名空间 |
| `unloadSemantics` | `"reversible" \| "worker-restart" \| "restart-required"` | 卸载语义 |
| `restartRequired` | `boolean` | 与 `restart-required` 必须一致 |
| `riskLevel` | `PluginRiskLevel` | 审批参考 |
| `build` | `{ scripts, output, requiresBuild }` | 构建声明 |

Patch 操作只有四种：`insert`、`replace`、`disable`、`remove`。`replace` 用完整 `config` 替换，不做深合并。

## 4. HearthPluginContext

| 成员 | 签名 | 说明 |
|---|---|---|
| `pluginId`、`generationId` | 只读 | 当前插件与 generation |
| `config` | 只读 `JsonObject` | 校验后的配置 |
| `signal` | `AbortSignal` | 卸载时中止 |
| `effect` | `(setup, label?) => HearthDisposable` | 可逆副作用 |
| `on` / `emit` / `parallel` / `serial` / `bail` / `waterfall` | 事件 | Cordis 派发模式 |
| `inject` | `(serviceId) => T` | 等待并读取 Service |
| `provide` | `(provider) => void` | 提供 Service，同一隔离域只能有一个 |
| `isolate` | `(serviceId) => HearthPluginContext` | 私有服务域 |
| `intercept` | `(serviceId, wrapper) => HearthPluginContext` | 包装子树内服务读取 |
| `use` | `(component, config?) => HearthPluginHandleV1` | 挂载子组件 |
| `state` | `PluginStateStoreV1` | `get/set/delete/keys` |
| `secrets` | `PluginSecretStoreV1` | `has/get`，只限 manifest 声明 |
| `logger` | `PluginLoggerV1` | `debug/info/warn/error` |
| `diagnostics.report` | `(diagnostic) => void` | 稳定 code + nextStep |
| `tools` / `runTools` / `modes` / `models` / `executors` / `prompts` / `routes` / `ui` / `triggers` / `workflows` | `{ register }` | 贡献注册，返回 disposable |

`HearthPluginHandleV1`：`pluginId`、`generationId`、`state`、`states`、`diagnostics`、`ready: Promise<void>`、`dispose()`。

## 5. 贡献类型

### 工具 `RuntimeToolContributionV1`

```ts
{
  descriptor: ToolDescriptorV1;
  execute(input: unknown, context: ToolCallContextV1): Promise<ToolResultV1>;
  probe?(context: ContributionProbeContextV1): Promise<ContributionProbeResultV1>;
}
```

`ToolDescriptorV1`：`name`、`description`、`parameters`（JSON Schema）、`effect`、`effectForArgs?`、`enabled?(surface)`、`requiresRunScope?`、`idempotency`、`resources`、`approval`、`timeoutMs`、`audited`。

### 运行期工具工厂 `RunToolContributionV1`

```ts
{
  id: string;
  description: string;
  create(input: RunToolFactoryContextV1): RuntimeToolContributionV1[] | Promise<RuntimeToolContributionV1[]>;
}
```

工厂输入：`generationId`、`runId`、`taskId`、`task`（JSON）、`outDir`、`goalId`、`mode`、`executorId`、`agentMode`、`mcpServerIds`、`signal`。工厂抛错只写 notice，不影响其它域。

### `hearth.tasks` Service

`hearth.tasks` 是 Kernel Service，插件必须在 `services.requires` 中声明后才能通过 `context.inject("hearth.tasks")` 读取。

| 方法 | 结果 |
|---|---|
| `listProjects({ availableOnly? })` | 可用 Hearth 项目摘要 |
| `listExecutors()` | 执行器能力摘要 |
| `create(input)` | `{ task, replayed, scheduled }` |
| `list({ status?, limit? })` | 当前 caller 创建的任务 |
| `get({ taskId })` | Task、Run、Approval、Effect、Checkpoint、Worktree 摘要 |
| `followUp({ taskId, message, clientRequestId })` | 新 Follow-up |
| `cancel({ taskId, reason?, clientRequestId })` | 取消结果 |

`create` 的权限只允许 `read-only` 与 `workspace`。项目任务固定 `taskKind=workspace`，`projectId` 必填。`externalRef` 使用 `plugin:<pluginId>:<clientRequestId>`，规范化请求 hash 防止同键不同请求。caller 由 Worker bridge、workflow 或 tool 注册作用域注入，插件不能传入自己的 `pluginId`。

网络默认拒绝。调用方给的 host 只有在宿主权限验证后进入任务快照。

### 模式 `ModeContributionV1`

```ts
{
  id: string;
  displayName: string;
  description: string;
  promptSectionIds: string[] | null;   // null = 全部
  toolPolicy: { include: string[] | null; exclude: string[] };
  selfModification: boolean;
  riskLevel: PluginRiskLevel;
}
```

### 提示词 `PromptSectionContributionV1`

`id`、`title`、`priority`、`scope`（`global|chat|task|plan|goal`）、`characterBudget`、`dependsOn`、`compose(input)`。

### 路由 `RouteContributionV1`

`id`、`method`、`path`（挂在 `/api/ext/<pluginId>` 下）、`permissions`、`handler(request)`、`probe?`。

`path` 支持 `:name` 单段动态参数，例如 `/tasks/:id`。动态段只匹配一个非空 `[A-Za-z0-9][A-Za-z0-9._:-]{0,199}` 值，handler 从 `request.path` 读取具体路径。数量相同的多个匹配贡献会被宿主拒绝为 `PLUGIN_ROUTE_AMBIGUOUS`，避免覆盖顺序决定结果。

### UI `UiContributionV1`

`id`、`slot`、`priority`、`title`、`icon`、`visibleWhen`、`renderer`（宿主 renderer 或 `trusted-local-component`）、`component`、`props`、`actions`、`permission`。宿主只解释固定 slot 与白名单组件。

`shell.page.main` 对应 `/plugins/<pluginId>` 原生页面。`form` 的 source、submit 和 success path 必须属于当前插件。`remote-table` 的 source 同理，支持 `columns`、`empty`、`refreshMs`，但只渲染安全文本和固定 key。

### 触发器 `TriggerContributionV1`

`id`、`kind`（`cron|event|webhook|file-change|manual`）、`displayName`、`configSchema`、`dryRun(config)`。

### 工作流 `WorkflowContributionV1`

`id`、`displayName`、`runOn?`、`steps`、`inputSchema`、`outputSchema`、`run(input, context)`。步骤类型：`tool`、`service`、`agent`、`condition`、`transform`、`delay`、`notify`；每个步骤有 `dependsOn`、`timeoutMs`、`retries`、`concurrencyKey`、`idempotencyKey`、`missedRun`（`skip|run-once`）。

### 模型、执行器与 Service

- `ModelContributionV1`：`id`、`provider`、`model`、`protocols`、`capabilities`、`probe?`
- `ExecutorContributionV1`：`id`、`displayName`、`description`、`supportsResume`、`capabilities`、`protocols?`、`health`、`canRun?`、`execute?`、`resume?`、`probe?`
- `ServiceProviderContributionV1<T>`：`definition`（`ServiceDefinitionV1`）、`providerId`、`priority`、`implementation`、`healthCheck?`

## 6. Generation

`HearthGenerationV1`：

| 字段 | 说明 |
|---|---|
| `schemaVersion` | 固定 `1` |
| `generationId` | `gen_` + 内容哈希片段 |
| `profileName`、`contentHash` | profile 与内容哈希 |
| `sources` | 来源层：`builtin-profile`、`base-bundle`、`enabled-bundle`、`profile-patch`、`user-patch`、`startup-overlay` |
| `orderedBundles`、`patchFiles` | 重启时用于恢复 profile 结构 |
| `entries` | 每个 entry 含 `state`、`activation`、`config`、`configHash`、`patchOrigin`、`manifest`、`diagnostics` |
| `dependencyGraph` | entry 依赖关系 |
| `providers` | Service Provider 记录 |
| `requiredEntries` | 必需 entry id |
| `contributions` | tools、runTools、modes、models、executors、prompts、routes、ui、triggers、workflows |
| `activation` | `active|degraded|rejected|restart-required` |
| `createdAt`、`auditId` | 审计 |

任务创建时写入 `generation_id`；切换 generation 后旧 generation 保留到引用归零。生成代码或 package 变更会在应用前记录插件包与 lockfile 快照。

## 7. Operation

`PluginOperationV1` 关键字段：`operationId`、`clientRequestId`、`phase`、`application`、`stage`、`target`、`expectedGenerationId`、`oldGenerationId`、`newGenerationId`、`packageResult`、`pendingBuilds`、`approvedBuilds`、`verification`、`rollback`、`diff`、`warnings`、时间戳。

- `packageResult` 含 `sha256`、`lockfileSha256`、`packageSnapshot`、`lockfileSnapshot`、`installedPath`、`buildApproved`。
- `rollback`：`attempted`、`ok`、`restoredGenerationId`、`restoredLockfile`、`message`。
- `clientRequestId` 保证幂等重放；`expectedGenerationId` 阻止过期计划。

## 8. 诊断与错误码

| code | 含义 |
|---|---|
| `INVALID_PLUGIN_MANIFEST` | manifest 校验失败 |
| `INVALID_PLUGIN_TYPE` | `pluginType` 不是 `declarative`、`worker` 或 `host` |
| `PLUGIN_COMPONENT_UNRESOLVED` | 宿主型插件缺少组件解析器 |
| `PLUGIN_ENTRY_REQUIRED` | 缺少可执行入口 |
| `DECLARATIVE_EXECUTABLE_REQUIRED` | 声明式插件声明执行型贡献 |
| `DUPLICATE_CONTRIBUTION` | 贡献 id 重复 |
| `SERVICE_PROVIDER_CONFLICT` | 同一隔离域 Provider 冲突 |
| `DUPLICATE_SERVICE_PROVIDER` / `DUPLICATE_MODE_CONTRIBUTION` | generation 构建期冲突 |
| `RUN_SCOPE_MISSING` | 运行期工具缺少 run 上下文 |
| `TOOL_UNAVAILABLE` | 工具在当前运行期不可用 |
| `STALE_GENERATION` | 计划基于过期 generation |
| `INVALID_PLAN` / `PLAN_CONFIG_NOT_JSON` | 计划校验失败 |
| `BUILD_NOT_APPROVED` | 构建脚本未批准 |
| `CODE_MANIFEST_MISSING` | 生成代码计划缺 manifest |
| `VERIFICATION_FAILED` | 激活或 probe 失败 |
| `KERNEL_SERVICES_PROTECTED` | 试图移除内核能力总线 |
| `PLUGIN_DISPOSE_FAILED` / `PLUGIN_DISPOSE_TIMEOUT` | 清理失败或超时 |
| `PLUGIN_OPTIONAL_ACTIVATION_FAILED` | 可选 entry 激活失败 |
| `PACKAGE_OPERATION_UNKNOWN` | 崩溃恢复后包操作状态未知 |
| `PACKAGE_OPERATION_IN_PROGRESS` | 同一安装请求仍在执行 |
| `PACKAGE_SNAPSHOT_MISSING` | 回滚快照缺失或被清理 |
| `PACKAGE_SNAPSHOT_RESTORE_FAILED` | 快照恢复失败，generation 仍回滚 |
| `SELF_MODIFICATION_LIMIT` | 同一任务自动自改超过 3 次 |
| `MODE_UNAVAILABLE` | 会话选择的模式不在 generation 中 |
| `DOMAIN_SOURCES_UNAVAILABLE` | 宿主未注入领域工具源 |
| `PLUGIN_SHADOW_MISMATCH` | 已退役（静态装配比较器已删除） |

## 9. HTTP 入口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/plugins/inspect` | generation、插件、贡献、模式、诊断、shadow 已移除 |
| GET | `/api/plugins/generations/current` | 当前 generation |
| GET | `/api/plugins/operations?limit=` | operation 与审计 |
| GET | `/api/plugins/operations/:id` | 单个 operation |
| POST | `/api/plugins/plan` | 预检计划 |
| POST | `/api/plugins/apply` | 应用计划 |
| POST | `/api/plugins/install` | 安装 package |
| POST | `/api/plugins/:id/enable`、`/disable` | 启停 entry |
| DELETE | `/api/plugins/:id` | 移除 entry |
| POST | `/api/plugins/:id/probe` | 真实能力 probe |
| POST | `/api/plugins/operations/:id/rollback` | 回滚 generation 与包快照 |
| GET | `/api/plugins/triggers`、`/workflows/runs` | 触发器与工作流运行 |
| POST | `/api/plugins/:id/triggers/:triggerId/run` | 手动运行触发器 |
| ANY | `/api/ext/:pluginId/*` | 插件路由 |

## 10. 环境变量

插件运行时不再有模式开关：`HEARTH_PLUGIN_RUNTIME` 与 `HEARTH_PLUGIN_SHADOW_POLICY` 已移除，设置它们不会改变行为。其余相关配置通过 profile、operation 与会话设置表达。
