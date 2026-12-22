---
title: 编写 Hearth 插件
description: 从 manifest、bundle patch、入口类型到贡献点、生命周期、调试与创造模式自改，说明如何为 Hearth 编写和验证插件。
---

# 编写 Hearth 插件

Hearth 的能力由固定 generation 提供：工具、运行期工具工厂、模式、模型、执行器、提示词、路由、UI、触发器和工作流都是插件贡献。写插件就是声明 manifest、选择一个入口类型、在入口里注册可撤销的贡献。

先读[插件运行时与 Generation](../architecture/system/plugin-runtime.md)了解 generation 与固定语义；本文只讲怎么写出一个能通过校验、能被 probe、能被回滚的插件。

## 1. 一个插件由什么组成

| 组成 | 作用 | 是否必需 |
|---|---|---|
| `hearth.plugin.json` | manifest：id、版本、兼容范围、类型、入口、权限、贡献描述、配置 schema | 必需 |
| `package.json` | 包元数据与依赖；本地/Git/npm 安装都从它开始 | 必需 |
| 入口文件 | 导出 `activate` / `default` / `hearthPlugin` 函数，接收 `HearthPluginContext` | `worker` 必需；`declarative` 不需要 |
| bundle / profile | 决定哪些插件 entry 进入 generation，以及 patch 覆盖顺序 | 安装后由 profile 决定 |

最小 manifest：

```json
{
  "apiVersion": "hearth.plugin/v1",
  "id": "acme.hello",
  "name": "Hello",
  "version": "1.0.0",
  "description": "Say hello through a contributed tool.",
  "hearthCompatibility": ">=0.9.1",
  "platform": { "os": ["any"], "arch": ["any"], "nodeRange": ">=22.23.2" },
  "source": { "kind": "local", "locator": "acme-hello", "integrity": null, "resolvedSha256": null, "commit": null, "lockfile": null },
  "pluginType": "worker",
  "entry": "index.js",
  "services": { "requires": [], "optional": [], "provides": [] },
  "configSchema": { "type": "object", "additionalProperties": false },
  "permissions": {
    "filesystem": { "read": [], "write": [] },
    "networkHosts": [],
    "secrets": [],
    "processes": false,
    "buildScripts": [],
    "hostCode": false,
    "crossVersionOverride": null
  },
  "contributions": { "tools": [], "runTools": [], "modes": [], "models": [], "executors": [], "prompts": [], "routes": [], "ui": [], "triggers": [], "workflows": [] },
  "stateNamespace": "acme.hello",
  "unloadSemantics": "reversible",
  "restartRequired": false,
  "riskLevel": "low",
  "build": { "scripts": [], "output": null, "requiresBuild": false }
}
```

约束：

- `id` 只允许小写字母、数字、`.`、`_`、`-`；`version` 是 `x.y.z` 语义化版本。
- `hearthCompatibility` 是版本区间（`^1.2.3`、`>=0.9.1`、`1.2 - 1.4` 等），与当前 Hearth 版本比较。
- `platform.nodeRange` 决定安装与激活平台；`os`/`arch` 取 `win32|darwin|linux|any` 与 `x64|arm64|any`。
- `pluginType` 为 `declarative`、`worker` 或 `host`，其它值在 manifest 校验阶段被拒绝（`INVALID_PLUGIN_TYPE`）。`host` 类型必须 `permissions.hostCode = true`，只能由可信宿主代码提供组件。
- `unloadSemantics = "restart-required"` 时必须 `restartRequired: true`；这种插件不会在线替换，需要重启宿主。
- `permissions` 里出现 `buildScripts`、`hostCode`、`networkHosts`、`secrets` 会进入插件专用审批。
- `contributions` 是给 probe 与 `plugin_inspect` 用的声明；运行时注册必须与声明一致，probe 会按声明逐项验证。

## 2. 入口与三种运行形态

### 声明式插件（`declarative`）

没有入口文件，只能声明数据型贡献：UI contribution、route、trigger、workflow。宿主用固定的 renderer 解释 UI，用配置里的静态响应回复 route。声明式插件适合"加一个按钮/面板/定时触发器"，不需要写代码。

包含执行型贡献（tool、executor）时，宿主只保留元数据并写 `DECLARATIVE_EXECUTABLE_REQUIRED` 诊断，不会注册空实现——要提供真实工具就必须用 `worker` 或 `host` 入口。

### Worker 插件（`worker`）

入口文件导出 `activate(context)`。宿主为每个插件启动独立 Node Worker，入口通过 `?generation=<id>` 加载；贡献注册与宿主能力调用走消息 RPC。

```js
export function activate(context) {
  context.tools.register({
    descriptor: {
      name: "acme_echo",
      description: "Echo the input text.",
      parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
      effect: "read",
      idempotency: "supported",
      resources: [],
      approval: "never",
      timeoutMs: 5_000,
      audited: false
    },
    async execute(input) {
      return { content: String(input?.text ?? "") };
    },
    async probe() {
      return { ok: true, message: "worker echo is reachable" };
    }
  });
}
```

Worker 限制：512 MB old generation / 64 MB young generation；崩溃会撤销该插件全部贡献、写 `WORKER_CRASHED` 诊断并保留宿主进程。Worker 与宿主同进程、同安全域，它是故障与生命周期隔离，不是恶意代码沙箱。

### 宿主插件（`host`）

入口是可信宿主代码（`permissions.hostCode = true`），可以注册任何贡献，包括执行器、模型和模式。宿主型插件必须由 `FirstPartyComponentRegistry` 提供组件；第三方宿主插件需要宿主显式注册解析器，否则激活阶段直接失败（`PLUGIN_COMPONENT_UNRESOLVED`）。这条约束是有意的：宿主代码不能靠 manifest 自己"声明"进进程。

## 3. 贡献点

`activate(context)` 拿到的 `HearthPluginContext` 提供以下注册入口，全部返回 `HearthDisposable`，并随 Fiber 卸载自动撤销：

| 入口 | 贡献类型 | 典型用途 |
|---|---|---|
| `context.tools.register` | 工具 | 模型可调用的原子能力 |
| `context.runTools.register` | 运行期工具工厂 | 工具集合取决于任务（目标、MCP 选择、子 Agent） |
| `context.modes.register` | 模式 | 工具面/提示词面/是否允许自改 |
| `context.prompts.register` | 提示词段 | 系统提示词、角色、编码规范 |
| `context.routes.register` | 路由 | `/api/ext/<pluginId>/*` 下的 HTTP 入口 |
| `context.ui.register` | UI contribution | 固定 slot 内的按钮、卡片、面板 |
| `context.triggers.register` | 触发器 | cron、事件、webhook、文件变化、手动 |
| `context.workflows.register` | 工作流 | 由触发器启动的多步骤编排 |
| `context.models.register` | 模型描述 | 协议与能力声明 |
| `context.executors.register` | 执行器 | 新的执行后端 |
| `context.provide` | 服务 Provider | 类型化 Service（需在 manifest 声明） |

其他宿主能力：

| 能力 | 说明 |
|---|---|
| `effect(setup)` | 注册需要清理的副作用；卸载时逆序执行 |
| `inject(serviceId)`、`isolate`、`intercept` | 等待/隔离/包装宿主 Service，拿不到原始 Fastify、HearthStore 或调度器 |
| `state` | 按插件命名空间隔离的 JSON KV（`stateNamespace` 决定命名空间） |
| `secrets` | 只读取 manifest 已声明的 secret reference |
| `logger`、`diagnostics.report` | 结构化日志与稳定诊断码 |
| `on`/`emit`/`parallel`/`serial`/`bail`/`waterfall` | Cordis 事件与派发模式 |

工具描述符里几个容易被忽略的字段：

- `effect`：`read|write|network|process|secret|external-side-effect|none`，决定审批与账本行为。
- `idempotency`：`required|supported|not-supported|none`；写入型工具应声明 `not-supported` 或提供幂等键。
- `enabled(surface)`：运行面裁剪，例如只在联网检索或目标任务时出现；不会被写进 generation 快照。
- `requiresRunScope`：工具依赖任务、目标、上下文包或浏览器会话；probe 会跳过它，不做无上下文的真实调用。
- `probe()`：无副作用的真实探测；写入型工具没有 probe 时 probe 会标记 skipped。

运行期工具工厂示例：

```js
export function activate(context) {
  context.runTools.register({
    id: "acme-goal-tools",
    description: "工具集合取决于当前任务目标",
    create(input) {
      if (!input.goalId) return [];
      return [/* RuntimeToolContributionV1[] */];
    }
  });
}
```

### 3.1 创建真实 Hearth 项目任务

需要把插件动作变成 Hearth Task 时，在 manifest 的 required services 中声明 `hearth.tasks`，再通过宿主的类型化 Service 读取。插件不能传项目路径代替 Hearth 项目 ID，也不能伪造 caller。

```js
export function activate(context) {
  const tasks = context.inject("hearth.tasks");
  context.routes.register({
    id: "create-task",
    method: "POST",
    path: "/tasks",
    permissions: [],
    async handler(request) {
      const result = await tasks.create({
        clientRequestId: "acme-task-1",
        projectId: request.body.projectId,
        title: "修复失败检查",
        goal: "复现、修复并验证问题",
        requestedProfile: "workspace",
        networkHosts: []
      });
      return { status: 201, body: { task: result.task, replayed: result.replayed } };
    }
  });
}
```

Service 规则：

- `listProjects`、`listExecutors`、`create`、`list`、`get`、`followUp`、`cancel` 是公开方法。
- `create` 强制 `projectId` 和 `taskKind=workspace`，权限只接受 `read-only` 或 `workspace`。
- `clientRequestId` 是插件命名空间内的稳定幂等键。相同键返回原任务，请求内容变化返回 `IDEMPOTENCY_CONFLICT`。
- `list/get/followUp/cancel` 只能读取当前 caller 插件创建的任务。
- caller 由宿主生成，不在插件输入中传递，也不能由插件覆盖。
- 网络默认拒绝。只有显式 `networkHosts` 保留 allowlist。

### 3.2 动态 Route

Route manifest 的 path 可以包含单段动态参数，例如 `/tasks/:id`、`/tasks/:id/follow-up`。动态参数只匹配一个非空安全段，不跨 `/`，handler 从 `request.path` 读取具体值。宿主按活动 generation 的 method 和 path 匹配，发现多个同等匹配时拒绝模糊分发。

Route 仍只挂在 `/api/ext/<pluginId>/*` 下。插件无法通过 path 或 query 指定另一个插件的 Route。

### 3.3 原生插件页与受控数据 renderer

`shell.page.main` 贡献显示在 `/plugins/<pluginId>`，页面只消费 manifest 声明的 UI contribution，不加载插件提供的浏览器 JavaScript。

- `form` 从当前插件的 GET Route 读取 `fields`、`values` 和 `options`，向当前插件的 mutation Route 提交 JSON。宿主 renderer 只显示 `text`、`textarea`、`select`、`checkbox`、`number`。
- `remote-table` 从当前插件的 GET Route 读取 `rows`。列为固定 key/label，页面隐藏或 contribution 卸载时停止轮询并取消请求。
- `source`、`submit`、action path 和成功后跳转都经过当前插件前缀校验。错误只显示稳定 code。

## 4. 配置、状态与权限

- `configSchema` 是 JSON Schema；安装/启用时宿主用 AJV 校验 entry 的 `config`，`replace` patch 是整体替换而不是深合并。
- `stateNamespace` 为 `null` 时插件不能使用 `state`；同一个 generation 内状态按命名空间隔离，新 generation 看到自己的一份。
- `permissions.filesystem`、`networkHosts`、`secrets`、`processes`、`buildScripts`、`hostCode` 都要如实声明；probe 与审批会读取它们。
- 需要构建脚本时在 `build.scripts` 声明，安装时必须显式批准（`BUILD_NOT_APPROVED`）；安装默认使用 `--ignore-scripts`。

## 5. 生命周期与可逆性

1. 安装：staging 目录 → 校验 manifest → 可选构建 → 计算树哈希 → 写安装 marker → 提交或回滚。
2. generation 构建：manifest 校验、配置校验、平台与版本检查、依赖环、Service 冲突、重复贡献。
3. 激活：按依赖序挂载，required 失败使 generation 失败，optional 失败只记 `plugin.optional.activation-failed`。
4. 运行：贡献从固定 generation 读取；任务 pin 自己的 generation。
5. 卸载：逆序 dispose effect；清理失败聚合为 `PLUGIN_DISPOSE_FAILED`，超时记 `PLUGIN_DISPOSE_TIMEOUT` 但不会卡住关闭。

规则：

- 不要在模块顶层做副作用；所有监听、定时器、连接都放进 `context.effect`，否则热切换会泄漏。
- 不要假设任务是唯一的；`ToolCallContextV1` 里的 `taskId`/`runId` 才是运行期身份。
- 声明 `restart-required` 的插件不会被在线替换；不要在其中缓存跨 generation 的可变状态。

## 6. 本地开发与调试

```bash
npm run typecheck                 # 全仓类型检查
npx vitest run apps/server/src/plugin-host.test.ts
npm run dev                       # 启动本地服务与 Web
```

流程建议：

1. 用 `local` 来源安装：插件中心粘贴本地绝对路径，或调用 `POST /api/plugins/install`。
2. 在插件中心或 `plugin_inspect` 的 `list_capabilities` 确认工具、UI、trigger 是否出现。
3. 用 `plugin_manager` 的 `probe` 或插件中心"探测"验证真实能力；失败时看 checks 与诊断码。
4. 修改后重新安装会生成新 generation；旧 generation 保留到引用归零，已跑任务不受影响。
5. 需要撤回时用 operation 回滚：恢复旧 generation，并恢复插件包与 lockfile 快照（最近 10 份）。

常见诊断码：

| 诊断 | 含义 | 修复 |
|---|---|---|
| `INVALID_PLUGIN_MANIFEST` | manifest 字段不合法 | 按校验信息修正 id/version/platform |
| `PLUGIN_COMPONENT_UNRESOLVED` | 宿主型插件没有解析器 | 改用 declarative/worker，或让宿主注册组件 |
| `PLUGIN_ENTRY_REQUIRED` | 缺少入口 | 声明 `entry` 或改为 declarative |
| `DECLARATIVE_EXECUTABLE_REQUIRED` | 声明式插件声明了执行型贡献 | 提供真实入口 |
| `DUPLICATE_CONTRIBUTION` | 同一贡献 id 注册两次 | 改 id 或去掉重复注册 |
| `SERVICE_PROVIDER_CONFLICT` | 同一隔离域有两个 Provider | 用 `isolate()` 或改 providerId |
| `RUN_SCOPE_MISSING` | 运行期工具没有 run 上下文 | 在 run 内调用，或让工具不依赖运行期数据 |
| `PACKAGE_SNAPSHOT_MISSING` | 回滚快照被清理 | 重新安装需要回滚的插件 |

## 7. 在创造模式里自改

创造模式下 Agent 可以按同一条流水线修改 profile：`plugin_inspect` 发现真实契约 → `plugin_customize` 应用并 probe。失败会自动回滚；成功后任务 generation 前移并自动续跑一轮，新能力下一轮直接可用。同一任务自动应用上限 3 次。

两种动作：

- `create`：一句话直达。只给 `goal` 与真正要交付的贡献（`codeFiles`、`ui`、`workflow`、`trigger`、`patches`、`dependencies`），宿主按当前 generation 与 profile 补全 `manifest`（id、版本、来源、类型、入口、平台、权限默认值）、`rollbackPoint` 与代码哈希。这是默认路径。
- `apply_and_probe`：需要精细控制或复用已保存计划时使用。计划缺省字段同样自动补全（`baseGenerationId`、`targetProfile`、数组字段、`rollbackPoint`、`riskLevel`），显式写出的字段仍按原样校验；`baseGenerationId` 过期、`plan.permissions` 与 `manifest.permissions` 不一致等冲突照旧报错，不会被补全掩盖。

细节约束：

- `codeFiles[].sha256` 可选；省略时宿主计算，填写后必须匹配，篡改仍报 `CODE_FILE_HASH_MISMATCH`。
- 生成的插件代码在本次调用的 staging 目录内构建，其构建随本次工具调用一并获批；第三方包的构建脚本仍需单独批准。
- 生成插件默认平台是 `>=22.13.0`（与 Hearth 的 Node 要求一致），需要更严格的范围时在 `manifest.platform` 显式声明。
- 宿主仍会检查 schema、依赖、Provider 冲突与 generation 基线；probe 失败自动回滚，修复重试最多两次。

入口：插件中心「一句话创建能力」会新建创造模式会话并预填需求，等价于手动切换创造模式后说出这句话。

边界：宿主代码与需要重启的插件必须如实声明；子 Agent 不继承插件管理工具；不要声称能热替换正在运行的执行器模块。

## 8. 发布前检查

- `hearthCompatibility` 区间与当前版本一致，`platform` 覆盖目标平台与 Node 版本。
- manifest 声明的贡献都能被 probe 通过；写入型工具有 probe 或明确的 skipped 理由。
- 所有副作用都注册在 `context.effect` 上；卸载后不留监听、定时器或连接。
- 工具名、UI id、route 路径不与内置能力冲突；需要私有服务时用 `isolate()`。
- 在标准模式与创造模式各跑一次：标准模式看不到插件管理工具，创造模式能看到并可回滚。
