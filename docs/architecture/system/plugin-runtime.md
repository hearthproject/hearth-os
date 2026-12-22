---
title: 插件运行时与 Generation
description: 说明 HearthOS 的 Cordis 生命周期适配、不可变 generation、能力总线、任务固定、插件操作账本与 Worker 隔离边界。
---

# 插件运行时与 Generation

> 本文依据 2026-12-11 工作区源码整理。状态标签统一为 `implemented`、`partial` 和 `design intent`。`implemented` 表示代码路径和自动测试已经存在。`partial` 表示主路径存在，但仍有静态装配、覆盖范围或真实验收缺口。`design intent` 表示目标契约已经写出，运行时尚未形成完整实现。

## 0. 一句话总览

HearthOS 把稳定的安全与持久化能力留在内核，把工具、模型、执行器、提示词、路由、UI、定时触发、工作流和领域能力放进带生命周期的作用域。每次配置变更先构建不可变的 `HearthGenerationV1`，新任务使用新 generation，运行中的任务继续固定启动时的 generation。Agent 通过真实契约发现、结构化计划、预检、事务应用、功能 probe 和回滚来修改这些能力。

```mermaid
flowchart LR
    Kernel[固定内核<br/>账本 · 租约 · 审批 · 密钥]
    Host[PluginHost<br/>profile · operation · generation]
    Runtime[Cordis Runtime<br/>Fiber · effect · service]
    Declarative[声明式插件]
    Worker[Node Worker 插件]
    HostCode[可信宿主代码插件]
    Contributions[工具 · 模型 · 执行器<br/>提示词 · 路由 · UI · 自动化]
    Task[运行任务<br/>固定 generation]
    Agent[Customizer Agent<br/>inspect · plan · apply · probe]

    Kernel --> Host
    Host --> Runtime
    Runtime --> Declarative
    Runtime --> Worker
    Runtime --> HostCode
    Declarative --> Contributions
    Worker --> Contributions
    HostCode --> Contributions
    Host --> Task
    Contributions --> Task
    Agent --> Kernel
    Agent --> Host
```

## 1. 实施状态

| 能力 | 状态 | 源码位置 | 当前边界 |
|---|---|---|---|
| 公共插件契约 | `implemented` | `packages/plugin-api` | 统一导出 manifest、context、generation、operation、diagnostic、route、UI、trigger 和 workflow 类型 |
| Cordis 生命周期适配 | `implemented` | `packages/plugin-runtime/src/runtime.ts` | 直接使用 `cordis@4.0.0-rc.15`。公开投影只暴露 Hearth 契约 |
| 第一方组件解析 | `implemented` | `apps/server/src/plugin-first-party-components.ts`、`apps/server/src/plugin-host-mount.ts` | 宿主不按插件 ID 写分支：内置插件经解析表挂载，其余按 `pluginType` 走 declarative、worker 或动态入口；无解析器的宿主型插件产生 `PLUGIN_COMPONENT_UNRESOLVED` |
| 生命周期投影 | `implemented` | `packages/plugin-runtime/src/runtime.ts` | `isolate(serviceId)` 提供私有服务域，`intercept(serviceId, wrapper)` 提供类型化读取包装；不交出原始 Cordis 对象。handle 暴露有序 `states`、清理失败聚合和清理超时 |
| 异步激活完成判定 | `implemented` | `packages/plugin-runtime/src/runtime.ts` | `ready` 同时等待 Cordis Fiber 和异步组件函数完成 |
| profile、bundle 和 patch | `implemented` | `packages/plugin-manager/src/generation.ts` | 支持四类 patch。`replace` 完整替换 `config` |
| 不可变 generation | `implemented` | `packages/plugin-manager/src/generation.ts` | profile 名、entry、依赖图、Provider、贡献、来源层和内容哈希组成快照 |
| operation、审计和 generation 持久化 | `implemented` | `packages/plugin-manager/src/sqlite-repository.ts`、`packages/eventlog/src/migrations/runtime.ts` | SQLite schema 48 保存 generation、operation、state、secret、trigger、workflow run 和 audit |
| 任务 generation 固定 | `implemented` | `apps/server/src/scheduler/run-attempt.ts`、`apps/server/src/plugin-host.ts` | 任务创建时写入 generation。旧 generation 在引用归零前保持可解析和可运行 |
| 动态 executor ID | `implemented` | `apps/server/src/executors.ts`、`apps/server/src/app/routes-a.ts` | `ExecutorId` 为字符串；能力支持完全来自 generation 声明的 `capabilities`，已删除静态 `CAPABILITY_SUPPORT` 映射。`/api/executors` 同时返回 `executorCatalog` |
| 关闭生命周期 | `implemented` | `apps/server/src/shutdown.ts`、`apps/server/src/app.ts` | 停止接收工作 → 冻结 trigger → 排空任务 → 释放 generation → 关资源；每阶段超时记为 unknown，不无限挂起 |
| 能力基线回归 | `implemented` | `apps/server/src/plugin-capability-parity.test.ts` | 用冻结的内置工具、域工具、执行器、提示词与 runTools 清单断言 generation 可达集合；静态装配与 Shadow 比较器已删除 |
| 工具、模型、提示词和执行器贡献 | `implemented` | `apps/server/src/plugin-tools.ts`、`apps/server/src/plugin-first-party-runtime.ts` | 第一方和插件贡献走同一运行时集合 |
| 域工具贡献 | `implemented` | `apps/server/src/plugin-domain-tools.ts`、`apps/server/src/plugin-run-scope.ts` | `personal`、`memory`、`context`、`webSearch`、`browser`、`library`、`skills` 七个域以 generation 贡献注册真实工具；运行期数据（任务、上下文包、浏览器会话）经 `PluginRunScope` 按 runId 注入 |
| 运行期工具贡献 | `implemented` | `apps/server/src/plugin-domain-run-tools.ts` | `goals`、`mcp`、`jobs`、`subagents` 四个域以 `runTools` 贡献声明工厂：generation 固定工厂 id，run 开始时按任务目标、MCP 选择与子 Agent 管理器生成工具；工厂失败只影响该域并写 notice |
| 模式贡献 | `implemented` | `packages/plugin-api/src/contracts.ts`、`apps/server/src/plugin-tools.ts`、`apps/server/src/plugin-modes.ts` | `modes` 贡献声明工具白名单/黑名单、提示词白名单与 `selfModification`；第一方 `hearth.mode.standard` / `hearth.mode.creation` 默认安装，会话 `capabilityMode` 写入任务列并在 run 期固定；未命中时保持宿主默认面 |
| 动态执行器工具边界 | `implemented` | `apps/server/src/executor-tool-gateway.ts` | 受控执行器调用经过 prepare、dispatch、settle 账本 |
| 插件任务服务 | `implemented` | `apps/server/src/plugin-task-service.ts`、`apps/server/src/plugin-kernel-services.ts` | `hearth.tasks` 以 caller scope、插件任务归属、请求 hash 与 `read-only/workspace` 上限创建真实项目任务 |
| 插件路由网关 | `implemented` | `apps/server/src/plugin-routes.ts` | 固定 Fastify 分发入口解析活动 generation 的贡献；支持单段 `:name` 动态 Route，并拒绝模糊匹配 |
| UI contribution | `implemented` | `apps/web/src/lib/plugin-contributions.tsx`、`apps/web/src/lib/plugin-renderers.tsx` | 固定 slot。宿主解释本地 renderer 和第一方白名单组件；原生插件页支持受控 `form` 与 `remote-table` |
| 插件中心 | `implemented` | `apps/web/src/pages/PluginsPage.tsx` | 展示插件、generation、诊断、operation、权限和回滚入口，并提供 `/plugins/:pluginId` 原生页面 |
| 自然语言管理工具 | `partial` | `apps/server/src/plugin-tools.ts`、`apps/server/src/plugin-creation-continuity.ts` | `plugin_inspect`、`plugin_manager` 提供 inspect、plan、apply、probe、rollback 原子动作；`plugin_customize` 把 apply→probe 合成一次操作并在 probe 失败时自动回滚。成功提交后把任务 generation 前移、入队一条 continuation 并写 `plugin.self_modified`，同一任务自动应用上限 3 次。生成代码计划在应用前记录插件包与 lockfile 快照，回滚时一并恢复 |
| Trigger 与 workflow 核心 | `partial` | `apps/server/src/plugin-automations.ts`、`packages/plugin-api/src/workflow.ts` | cron、event、webhook、file-change、manual、七种 step、`runOn`、`concurrencyKey` 串行、step 级 `idempotencyKey`、`missedRun` 的 skip/run-once 和持久 run 已实现；真实外部源与全部场景端到端覆盖仍缺 |
| npm、Git、tarball 和本地安装 | `implemented` | `apps/server/src/plugin-installer.ts`、`apps/server/src/plugin-package-snapshot.ts` | staging、哈希、lockfile、构建审批、超时和 Windows 进程树终止存在；安装 marker 在崩溃后恢复备份目录并重算哈希。安装与生成代码计划在变更前记录 `installed/` 与 lockfile 快照，rollback 恢复旧 generation、插件包与 lockfile（`restoredLockfile=true`），快照保留最近 10 份 |
| Worker 生命周期隔离 | `implemented` | `apps/server/src/plugin-worker-runtime.ts`、`apps/server/src/plugin-worker-sandbox.ts` | 独立线程、RPC、内存限制、崩溃撤权、优雅退出和强制终止已有测试 |
| 领域服务 Provider 化 | `implemented` | `apps/server/src/plugin-kernel-services.ts`、`apps/server/src/plugin-first-party-runtime.ts` | `hearth.context`、`hearth.memory`、`hearth.skills`、`hearth.mcp`、`hearth.browser`、`hearth.library`、`hearth.jobs` 都由 `hearth.domain-services` 以 `kernelOwned=false` 提供；browser/library/jobs 域插件的 manifest 声明 `requires`，工具在挂载时通过 `context.inject` 取服务，宿主单例只作为 provider 来源。子 Agent 管理器仍是 run 级对象，由 runTools 传递 |
| 自然语言验收 | `partial` | `apps/server/src/creation-mode.test.ts` | 白盒验收覆盖三个中文场景：新增工具、每天 9 点的定时工作流、提示词 + UI 卡片；同时覆盖 probe 失败回滚、任务 generation 前移与续跑、标准模式不含管理工具、自改上限。真实模型 smoke 尚未执行 |
| 恶意代码安全沙箱 | `design intent` | `apps/server/src/plugin-worker-runtime.ts` | Node Worker 只提供故障与生命周期隔离，不能宣称是完整安全边界 |

## 2. 固定内核与可替换边界

内核固定持有事件账本、任务持久化、operation 账本、检查点恢复、租约、epoch fencing、审批、副作用账本、对账、取消、暂停、预算、子 Agent 清理、handoff、密钥库、Plugin Manager 和 generation 发布器。它们不出现在可替换 Provider 表中。

`HearthPluginContext` 不暴露 Fastify 实例、`HearthStore`、调度器或任意 SQLite 连接。插件只能使用下面的宿主能力。

| 宿主能力 | 实际作用 |
|---|---|
| `effect` | 将监听器、贡献和清理函数绑定到 Cordis Fiber |
| `inject`、`provide`、`use` | 等待服务、提供类型化 Provider、挂载子组件 |
| `isolate`、`intercept` | 在私有服务域内提供 Provider，或为本子树包装服务读取 |
| `on`、`emit`、`parallel`、`serial`、`bail`、`waterfall` | 使用 Cordis 事件语义 |
| `tools`、`models`、`executors`、`prompts` | 注册可撤销能力贡献 |
| `routes`、`ui`、`triggers`、`workflows` | 注册宿主解释的扩展入口 |
| `inject("hearth.tasks")` | 在 caller scope 内列项目、执行器、创建、查询、Follow-up 与取消真实项目任务 |
| `state` | 访问按插件命名空间隔离的 JSON KV |
| `secrets` | 只读取 manifest 已声明的 secret reference |
| `diagnostics`、`logger` | 写结构化诊断和日志 |

内核仍负责权限、审批、任务状态、副作用和持久化。插件接管执行位置，不接管安全账本。

## 3. Cordis 生命周期适配

### 3.1 Context 与 Fiber

`HearthPluginRuntime` 持有 Cordis 根 Context。每个 `mount()` 创建独立 Fiber，manifest 的 required Service 被转换成 Cordis `inject` 键。依赖缺失时 Fiber 保持 `pending`，Provider 出现后 Cordis 重新激活依赖组件，Provider 消失后依赖组件进入卸载流程。

挂载循环对插件 ID 没有知识。`PluginHost` 只查询 `FirstPartyComponentRegistry`：命中就挂载对应组件，未命中则按 manifest 的 `pluginType` 选择声明式组件、Node Worker 或动态入口。新增一个内置能力等于新增一条注册表项和一个 generation entry，不需要修改挂载循环。声明为 `host` 的插件必须由解析表提供组件：没有解析器时在激活阶段产生 `PLUGIN_COMPONENT_UNRESOLVED` 诊断并使该 generation 激活失败（optional entry 也会失败），而不是静默跳过。内核与领域服务 ID 仍在初始化、保护性移除和 generation 校验中显式引用。

### 3.6 域工具与运行期作用域

域插件在 mount 时注册真实 `AgentTool`，工具定义只依赖宿主单例；每次调用需要的运行期数据由 `PluginRunScope` 提供。调度器在 run 开始时把任务、运行 ID、输出目录、目标、上下文包、MCP 选择写入作用域，run 结束（`run-task` 的 finally）释放该任务的全部作用域。工具通过调用上下文里的 `runId`（缺失时回退到任务最近一次 run）解析作用域；没有作用域的调用（内核 `hearth.tools.invoke`、workflow step）返回结构化 `RUN_SCOPE_MISSING`，不会让进程崩溃。

工具面按运行上下文裁剪：`ToolDescriptorV1.enabled(surface)` 在构造 run 工具面时求值，`surface` 携带任务类型、目标、上下文包、MCP 选择和网络权限。因此 `web_search` 只在联网检索设置开启且任务确实需要公开检索时出现，`expand_ref` 只在有上下文包时出现。`requiresRunScope` 的工具在 probe 阶段标记为 skipped，不做无上下文的真实调用。

`runTools` 贡献用于工具集合本身取决于 run 的能力。插件在挂载时注册 `RunToolContributionV1 { id, description, create(context) }`，manifest 只声明 `{ id, description }`；调度器在 run 开始时把任务 JSON、目标、模式、执行器、团队模式、MCP 选择和信号传给 `create()`，返回的工具按贡献所属插件包成 agent 工具。工厂抛错会被聚合成 notice（`plugin:run-tools:<domain>:<runId>`），其余域继续提供工具。目标是任务级、MCP 是选择级、后台作业是运行期注册级、子 Agent 是团队模式级——四者都由插件根据 run 上下文决定是否提供工具。调度器只为子 Agent 准备 `SubagentTaskManager`、预算与授权回调，并把句柄挂到 `PluginRunScope`；具体暴露 `agent`/`delegate_task` 还是生命周期工具由 subagents 插件决定。

只有调度器、没有插件宿主的嵌入方不会获得插件工具、域工具或委派工具：`createRunToolAgentTools()` 直接返回空集合。生产路径（`dsh`/桌面端/服务端）始终有 `PluginHost`，因此这一空集合只影响嵌入式测试或只跑调度器的库用法。

`modes` 贡献把「标准 / 创造 / 第三方模式」做成数据而不是宿主分支。贡献声明 `toolPolicy`（`include` 为 null 表示全部、`exclude` 始终生效）、`promptSectionIds`（null 表示全部提示词段）和 `selfModification`。`createPluginAgentTools(host, generation, surface, modeId)` 先按模式过滤工具，再按 run surface 过滤可用性；`selfModification=false` 的模式不会出现 `plugin_manager` / `plugin_customize`，`plugin_inspect` 始终保留。`composePluginPromptContributions` 接受 `modeId` 并按提示词白名单裁剪。模式 id 未命中时不做任何过滤（保持宿主默认面），由调用方诊断。

| Hearth 状态 | Cordis Fiber 状态 | 含义 |
|---|---|---|
| `pending` | `PENDING` | 等待 required Service |
| `loading` | `LOADING` | 正在执行组件和初始化 effect |
| `active` | `ACTIVE` | Fiber 和异步组件都已完成 |
| `updating` | `UPDATING` | 配置更新正在进行 |
| `failed` | `FAILED` | 激活、注册或更新失败 |
| `unloading` | `UNLOADING` | 正在执行反向清理 |
| `disposed` | `DISPOSED` | 生命周期结束 |

异步组件曾暴露一个容易误判的窗口。Cordis Fiber 可能在组件 Promise 尚未完成时先进入 active。当前 `ready` 使用 `Promise.all()` 同时等待 Fiber 和 `componentCompletion`，因此 Host 只会在延迟注册和 Worker 初始化完成后提交 generation。

### 3.2 effect 与可逆贡献

所有工具、模型、执行器、提示词、路由、trigger、workflow、UI 和 Service Provider 都通过 Fiber effect 注册。组件卸载时 Cordis 逆序执行清理。失败或 Worker 崩溃时，Worker bridge 会主动撤销其 contribution，因此活动 generation 的实时 capability 视图不会继续返回失效入口。

generation 的 manifest 快照保持不可变。实时 capability 视图来自每个固定 generation 的 runtime 注册表。插件被新 generation 禁用后，新任务看不到该能力，旧任务仍然使用其固定 runtime。

### 3.3 Service 与冲突

`provide()` 创建 Cordis Service binding，并记录 Provider ID、插件 ID、generation ID、Service 定义、版本、优先级和健康状态。同一 generation 出现两个同 Service Provider 时，generation 构建阶段产生 `DUPLICATE_SERVICE_PROVIDER`，运行时注册也以 `SERVICE_PROVIDER_CONFLICT` 阻断。

`isolate(serviceId)` 返回一个子上下文，其服务读取和 `provide()` 只落在该私有域内；同一插件可以在私有域中提供与宿主同 ID 的 Provider，而根域解析结果不受影响。`intercept(serviceId, wrapper)` 返回的子上下文会让 `inject()` 以及通过 `use()` 挂载的子组件读取到包装后的实现。两者都校验 `isHearthServiceId`，插件仍拿不到原始 Cordis、Fastify、HearthStore 或调度器对象。

清理失败不会中断同一插件的其余 effect。每个 effect 包装 disposer，异常被收集为 `PLUGIN_DISPOSE_FAILED` 诊断；`handle.dispose()` 是幂等的，并在 `disposeTimeoutMs` 后记录 `PLUGIN_DISPOSE_TIMEOUT` 后继续关闭其余插件。

### 3.4 关闭顺序

`ShutdownCoordinator` 严格按阶段执行，`beginShutdown()` 幂等：

1. `stop-accepting-work`：`acceptsWork()` 变为 false，Fastify `onRequest` 对非 GET 的 `/api` 请求返回 `503 SHUTTING_DOWN`。
2. `freeze-triggers`：`PluginAutomationService.stop()` 设置 `frozen`，tick、事件与文件监听不再产生新 run。
3. `drain-task-generations`：`HearthScheduler.stop()` 中止并等待在途 run。
4. `dispose-generations`：`PluginHost.close()` 逆序释放 generation。
5. `closed`：关闭数据库等终端资源。

任一阶段超时只记录 `SHUTDOWN_PHASE_TIMEOUT` 并把该阶段放入 `unknownWork`，不会让进程无限等待；失败则聚合进 `failures` 并继续后续阶段。

### 3.5 能力基线回归

静态装配退役后不再有运行期比较器。`plugin-capability-parity.test.ts` 冻结了改造前由静态装配提供的可达集合：全部内置工具名、域工具名、三个执行器、原生提示词 id 和 `goals`/`mcp`/`jobs` 三个 runTools 工厂。任何一次 generation 组装如果漏掉其中一项，测试直接失败。新增能力只需要更新该基线，不需要恢复旁路实现。

## 4. Generation 的组成与发布

### 4.1 来源优先级

generation request 由以下层组成。顺序固定，后层 patch 覆盖前层。

1. 内置 profile entry。
2. 第一个 bundle 作为 `base-bundle`。
3. 其余已启用 bundle 按 `orderedBundles` 顺序应用。
4. profile patch。
5. 用户 patch。
6. 启动 overlay。

patch 只接受 `insert`、`replace`、`disable` 和 `remove`。`replace` 用新的完整 `config` 对象替换 entry 配置，执行器不进行隐式深合并。

### 4.2 构建检查

构建阶段会检查 manifest、配置 JSON Schema、版本范围、平台、Node 范围、entry 和 manifest 版本一致性、重复 ID、缺失 bundle、required Service、重复 Provider 和依赖环。required entry 失败时拒绝 generation。optional entry 失败时保留成功能力，并把 generation 标为降级。

内容哈希覆盖 profile 名、generation entry、贡献和 Provider。generation ID 使用 `gen_` 前缀和哈希片段。相同规范化内容生成相同 ID。

generation 快照同时保存 `orderedBundles`、`patchFiles` 和每个 entry 的 `patchOrigin`。重启后如果 profile 文件丢失，宿主可以从 SQLite 的 generation 恢复 bundle 顺序和每个 entry 最后被哪一层修改；已应用的 patch 文件不再重新读取，避免磁盘上的 patch 与已验证 generation 不一致。

### 4.3 激活结果

| 结果 | 行为 |
|---|---|
| `active` | 所有 required 与已启用能力满足要求 |
| `degraded` | 存在可选失败或非致命诊断，成功贡献继续可用 |
| `rejected` | required 失败、配置无效、依赖无法解析或出现 hard conflict |
| `restart-required` | 目标插件要求宿主重启才能安全替换 |

配置文件型插件支持在线 generation 切换。Worker 插件通过新 Worker 切换。可信宿主代码默认声明 `restart-required`，避免在进程内替换正在执行的模块。

### 4.4 固定与释放

任务记录保存 `generation_id`。调度器运行任务时优先读取该值，不在 run 中途切换工具表、模型、执行器或提示词。切换活动 generation 后，Host 保留旧 runtime，直到以下引用全部消失。

- 非终态任务仍引用旧 generation。
- 当前显式 retain 计数没有归零。
- workflow run 或 operation 正在固定该 generation。

释放策略由 `retainGeneration()`、`pruneGenerations()` 和生命周期关闭顺序共同完成。

## 5. 插件操作控制流

```mermaid
sequenceDiagram
    participant A as Agent
    participant I as plugin_inspect
    participant M as plugin_manager
    participant O as Operation Ledger
    participant P as Package Staging
    participant R as Generation Runtime
    participant S as Scheduler

    A->>I: get_generation + list_capabilities
    I-->>A: Service 签名 · schema · 工具 · slot
    A->>M: plan 或 install_bundle
    M->>M: schema · 依赖 · 平台 · 冲突 · 审批
    M->>O: prepared / started
    M->>P: 隔离安装和完整性检查
    P-->>M: candidate package
    M->>R: 构建影子 generation 并 probe Provider
    alt 验证成功
        R-->>M: committed generation
        M->>O: settled + audit
    else 验证失败
        M->>P: 恢复 package 与 lockfile
        M->>O: failed 或 unknown
        M-->>A: 诊断 · 日志 · nextStep
    end
    S->>R: 新任务固定新 generation
```

变更 API 使用 `clientRequestId` 支持幂等重试，使用 `expectedGenerationId` 阻断过期计划。operation 记录保留原始目标、actor、task、阶段、application、generation、diff、审批、验证、回滚、日志路径和时间戳。

package 操作先持久化 `started`。进程在外部副作用窗口崩溃后，恢复逻辑把操作标记为 `unknown`，并依赖文件锁、安装目录哈希、package manifest 和 operation 记录复核。无法证明安全完成时不自动重复安装。

## 6. 能力总线的实际路径

| 能力 | 当前实现 |
|---|---|
| 工具 | `hearth.tools` 和 runtime tool collection。任务工具目录从固定 generation 构造，继续使用 direct/deferred 检索和 32 个直接工具上限 |
| 运行期工具 | `goals`、`mcp`、`jobs` 经 `runTools` 工厂按 run 生成；`subagents` 仍由调度器在 team 模式下直接组装委派工具 |
| 模型 | 第一方协议描述和动态 model contribution。真实模型请求仍由现有模型适配层发起 |
| 执行器 | `native`、`codex`、`deepseek-harness` 作为第一方 Provider，新 executor ID 走动态 registry |
| 提示词 | prompt provider 按优先级和 scope 组合。原生 executor 从固定 generation 读取 section |
| 路由 | 固定 Fastify 网关按 `/api/ext/<pluginId>/*` 解析 contribution，支持单段动态参数并拒绝跨插件 path 与模糊匹配。卸载后活动 generation 返回 404 语义 |
| UI | Web 宿主读取 contribution snapshot，只解释固定 renderer、固定 slot 和本地组件白名单。`shell.page.main` 提供 `/plugins/<pluginId>`，`form` 与 `remote-table` 只访问当前插件 Route |
| 任务 | `hearth.tasks` Kernel Service 使用宿主注入的 caller 创建项目任务。插件只能申请 `read-only` 或 `workspace`，任务列表按插件归属过滤，重放由 `clientRequestId` 与 request hash 约束 |
| 自动化 | trigger 和 workflow 记录持久化到 SQLite。插件禁用后新触发停止进入队列，已启动 run 固定旧 generation。`runOn` 决定哪个触发器类型可以启动 workflow；同一 `concurrencyKey` 的 step 串行；`idempotencyKey` 在 `plugin_workflow_step_keys` 中复用已结算输出；`missedRun` 只接受 `skip` / `run-once` |
| 诊断 | runtime、generation、operation 和 package 层产生稳定 code、severity、nextStep 与修复动作 |

执行器不能直接执行插件工具。`executeExecutorTool()` 在宿主内完成工具查找、参数哈希、operation ID、prepare、dispatch、settle、外部写回执检查和 unknown 阻断。

## 7. 自然语言定制闭环

Customizer 的有效流程由五个阶段组成。

1. 发现。先调用 `plugin_inspect.get_generation` 和 `plugin_inspect.list_capabilities`，读取真实 Service 签名、配置 schema、工具、事件、workflow step 和 UI slot。
2. 计划。生成 `PluginChangePlanV1`，包含目标、base generation、manifest、patch、workflow、trigger、UI、代码文件、依赖、权限、secret、验证步骤、副作用和回滚点。
3. 预检。Manager 检查 schema、依赖、环、平台、版本、Provider 冲突、来源、构建脚本、权限和风险。stale generation 直接拒绝。
4. 应用。先写 operation，再 stage package、构建候选 generation、启动候选 Provider 或 Worker、执行真实 probe，最后提交活动 generation。
5. 修复或回滚。`plugin_customize.apply_and_probe` 把“应用→真实 probe”合成一次可审计操作：probe 未通过时立即回滚到应用前的 generation，并返回每个插件的检查结果与回滚结果；修复重试由 Agent 根据诊断再次提交计划，宿主最多接受两次显式重试，不做隐式自动修复。涉及生成代码或 package 变更时，应用前会把 `plugins/installed/` 与其中的 lockfile 复制到 `plugins/snapshots/`，回滚同时恢复旧 generation、插件包与 lockfile，并把 `restoredLockfile` 置为 true；快照恢复失败会写 `PACKAGE_SNAPSHOT_RESTORE_FAILED` 诊断，generation 仍然回滚。

probe 通过后，如果新 generation 与计划基线不同，宿主把该任务的 `generation_id` 前移并写入一条 `plugin` 来源的排队补充信息。本轮 run 结束后调度器看到排队补充信息，会以新 generation 再起一轮 run，新工具、提示词、触发器与 UI 贡献在下一轮直接可用。旧 generation 由 `retainGeneration()` 在 run 期间持有，run 结束后才允许回收。同一任务最多自动应用 3 次；超过后 `plugin_customize` 返回 `SELF_MODIFICATION_LIMIT`，要求 Agent 停下来与用户确认。

低风险声明式变更可以自动应用。第三方代码、构建脚本、新增文件系统或网络权限、secret 访问、兼容豁免和宿主代码需要插件专用审批。自然语言重新表述不会绕过审批或任务权限。

## 8. Worker RPC 与隔离边界

Worker 插件不直接 `import()` 到宿主。`createWorkerPluginComponent()` 启动独立 Node Worker，入口使用当前 generation 查询参数加载。Worker 通过消息 RPC 注册 contribution 和请求宿主能力。

| RPC 方向 | 支持内容 |
|---|---|
| Worker 到宿主 | state、secret、diagnostic、logger、service invoke、callback |
| Worker 注册 | service、tool、runTool、mode、model、executor、prompt、route、trigger、workflow、UI |
| Host 到 Worker | contribution invoke、probe、workflow run、abort、dispose |
| 执行器回调 | `callTool`、`onProgress` 回到宿主 gateway |

Worker 使用 512 MB old generation 和 64 MB young generation 限制。异常退出会拒绝待处理调用、撤销 contribution、写 `WORKER_CRASHED` 诊断并保留宿主进程。dispose 先尝试优雅退出，两秒后调用 `terminate()`。

Node Worker 与宿主共享同一进程安全域。文件权限、网络、密钥和进程访问仍依赖 manifest 权限、宿主 RPC 校验、来源信任和操作系统边界。当前实现提供故障隔离和生命周期隔离，恶意代码防护仍属于 `design intent`。

Worker 调用 `hearth.tasks` 时，宿主 bridge 注入当前 Worker 的 `pluginId` 与 `generationId`。插件输入不能覆盖这个 caller。RunTools 工厂和每次工具调用通过 execution token 回到 Worker 内现有的真实实现，并把父调用信号传递给宿主 Service，取消任务时中止下游调用。

## 9. 完整任务 trace

```mermaid
flowchart TD
    Goal[用户目标] --> Inspect[plugin_inspect 发现真实契约]
    Inspect --> Plan[PluginChangePlanV1]
    Plan --> Validate[预检与风险分类]
    Validate --> Operation[持久 operation started]
    Operation --> Stage[staging 安装与构建]
    Stage --> Shadow[候选 generation 挂载]
    Shadow --> Probe[真实能力 probe]
    Probe --> Commit[提交活动 generation]
    Commit --> CreateTask[新任务写入 generation_id]
    CreateTask --> Pin[run 固定 generation]
    Pin --> Catalog[构造 ToolCatalog 与 prompt]
    Catalog --> Executor[执行器调用]
    Executor --> Gateway[toolGateway]
    Gateway --> Ledger[prepare · dispatch · settle]
    Ledger --> Result[最终结果与审计]
    Result --> Release[generation 引用释放]
    Release --> Cleanup[LIFO effect 清理]
```

一个跨 generation 的关键场景如下。

1. 会话开始时存在 `G1`。
2. 用户要求新增 executor 或 workflow。
3. Customizer 基于 `G1` 生成计划并提交。
4. Host 构建 `G2`，活动指针切到 `G2`。
5. 新任务保存 `G2`，同一会话下一轮模型请求看到新能力。
6. 已经在 `G1` 运行的任务继续读取 `G1` 工具和提示词。
7. `G1` 的显式引用与运行任务全部终止后，Host 逆序释放 effects 和 Worker。
8. 被删除插件的新入口不再出现在 `G2`，旧任务不会遭遇运行中能力互换。

## 10. 兼容性与回滚

运行时只有一条路径：generation 固定 + 插件贡献。`HEARTH_PLUGIN_RUNTIME` 与 `HEARTH_PLUGIN_SHADOW_POLICY` 已移除；设置它们不会改变行为。回滚依靠 generation 历史与 operation 回滚，不再依赖静态装配开关。

旧 executor ID 永久兼容。`native` 仍是默认选择。旧 JSON 响应保留三个 legacy key，同时提供动态 `executorCatalog`。未知插件 executor ID 保持用户选择并显示 unavailable，插件恢复后重新可用。

旧工具名、旧 API 路径、旧 settings 和旧任务数据继续可读。SQLite 的 `executor_id` 保持 `TEXT`，不添加阻止新 ID 的 CHECK 约束。

## 11. 已知缺口

以下内容仍是 `partial` 或 `design intent`。

- Cordis isolate 与 intercept 已通过 `HearthPluginContext` 暴露并有单元测试，但兼容测试尚未覆盖所有 Fiber 过渡状态。
- Worker isolation 是故障与生命周期隔离。它没有提供抵御恶意 Node 代码的完整沙箱。
- 真实模型 smoke 尚未执行。三个中文自然语言验收尚未完成（白盒闭环已覆盖）。
- 真实断电恢复尚未执行。当前覆盖的是故障注入和 operation unknown 恢复路径。
- 安装失败矩阵已覆盖缺失/非法 manifest、未批准构建脚本、本地来源缺失、Git clone 失败、tarball 缺失与 Windows 进程树终止；仍需覆盖 registry 超时、断网、tarball 损坏与 Git commit 缺失。
- 性能门槛已有自动测试和一次测量，但完整桌面启动与 200 插件冷构建仍需在最终发布环境复测。

## 12. 验证基线

当前自动测试覆盖 generation 来源顺序、完整配置替换、required 与 optional 激活、循环依赖、Provider 冲突、stale generation、动态 executor、generation 固定、Worker route、Worker tool、Worker crash、effect LIFO、异步组件激活、事件模式、状态命名空间、secret 声明、tool gateway 账本、UI renderer、插件中心和 operation 事件。

最终验收必须继续检查 TypeScript、生产构建、Web 测试、long-run、lint、浏览器 E2E、Node 22 全量测试和 Tauri 打包。能力基线回归与 generation 创建路径是发布前的必过项。
