# 版本变更记录

## Unreleased

### 一句话创建插件能力

- `plugin_customize` 新增 `create` 动作：只给 `goal`（以及要交付的 `codeFiles`、`ui`、`workflow`、`trigger` 等贡献）即可创建插件；宿主按当前 generation 与 profile 补全 manifest、权限默认值、回滚点、插件 id 与代码哈希，再应用并真实 probe，失败自动回滚。
- `apply_and_probe` 接受部分计划：缺省的 `baseGenerationId`、`targetProfile`、数组字段、`rollbackPoint`、`riskLevel` 自动补全；显式写出的 generation、权限或 secret 冲突仍照旧报错，不会被补全掩盖。
- `codeFiles[].sha256` 改为可选，省略时由宿主按内容计算；填了仍校验，篡改继续报 `CODE_FILE_HASH_MISMATCH`。
- 生成插件默认平台改为 `>=22.13.0`，与 Hearth 的 Node 要求一致，不再被 `createEmptyManifest` 的窄范围挡掉；生成代码的构建随本次 `plugin_customize` 调用一并获批，第三方包的构建脚本仍需单独批准。
- 插件中心新增「一句话创建能力」入口：输入一句需求后新建创造模式会话并预填该句，落地为 `plugin_customize.create`。
- 白盒验收新增真实 worker 工具用例：只给 `goal` 与 `index.js`（不写 sha256/manifest 细节）即可创建 `echo_created` 工具，续跑一轮后真实调用返回 `echo:one sentence`。

### 权限档位真正生效

- `resolveTaskPermissions` 不再恒返回完全权限：只读档位清空写根目录并关闭网络，工作区档位把读写收在给定 roots 内，`trusted` / `danger` 才是整盘可写（网络分别 allowlist / open）。未指定档位时默认 `workspace`，`approvalMode=full` 不会提升档位；已有显式权限快照保持不变。
- 审批模式与档位分离：`approvalMode` 只决定动作策略要不要问，档位决定能不能做；`service.permissionModeForTask` 按档位映射到 `read-only` / `workspace` / `full`。
- 委派子任务继承父任务档位，不再因为 `readRoots` / `writeRoots` 被忽略而默认拿到完全权限；`nativePermissionsFor` 也按冻结档位收口写根目录。
- 会话设置新增 `permissionProfile`，聊天输入区可直接切「完全权限 / 工作区可写 / 只读」；README、威胁模型、能力矩阵与工程文档同步改写。

### 运行循环拆分与模型流式通道

- `runAgent` 从 1445 行降到百余行：42 个可变状态收进显式 `RunState`，装配逻辑拆成 `createRunState` / `createRunContext`，每轮逻辑拆成 `runTurn` / `runTurnBody` / `requestModelTurn` / `runToolCalls` / `invokeToolCall`，并返回 `TurnOutcome` 说明是继续还是收尾。行为不变，`packages/agent-runtime` 全量用例保持通过。
- `AgentModel` 新增可选的第五个参数 `AgentModelStream`：`reasoning` 透出推理模型的思考增量，`toolCall` 透出工具名与累计参数；不实现它的 provider 完全不受影响。
- OpenAI 兼容协议解析 `reasoning_content` / `reasoning`，Anthropic 解析 `thinking_delta`，Responses 解析 `reasoning_summary_text.delta`；工具参数增量在回合结束前就能拿到。
- 运行时按回合落一条 `reasoning.message`，并按 400ms 节流发出 `tool.preview`；聊天里思考折叠成「思考」一行，参数生成中先显示占位行，真正的调用开始后自动替换。

### 流式过程行收敛为一行一个动作

- 折叠行改为「动词 + 关键参数 + in 路径」：检索显示引号包住的 pattern，命令显示命令行，写入显示目标文件，MCP 工具显示「服务器/方法」，未知工具退回「已调用 <工具名>」。
- 展开卡片第一行按 `工具名 {原始参数}` 呈现，原始输出仍在下方等宽展示，并带复制按钮；失败卡片用红边保留错误码、退出码与失败原因。
- 归类与参数提取放进 `apps/web/src/lib/toolRow.ts`，覆盖 Grep/Read/Write/Edit/shell/fetch/browser/MCP 与参数被截断的情况。

### 安装失败矩阵与 Worker 威胁边界

- 安装失败矩阵新增 Git clone 失败与 tarball 缺失两条离线用例，断言失败码为 `PACKAGE_COMMAND_FAILED` 且不残留安装 marker/staging。
- 威胁模型新增「插件边界（Host 代码与 Worker）」：明确 Worker 是故障与生命周期隔离，不是恶意代码沙箱；host 插件安装即执行，必须走插件专用审批与组件解析器；内核能力不可替换。
- 插件运行时文档同步安装失败矩阵的覆盖范围。

### browser、library、jobs 接入领域 Service 总线

- 新增 `hearth.browser`、`hearth.library`、`hearth.jobs` 三个领域 Service，由 `hearth.domain-services` 提供；宿主单例只作为 provider 来源，来源缺失时 provider 存在但健康状态为 degraded。
- browser / library / jobs 域插件的 manifest 增加 `services.requires`，工具在挂载时通过 `context.inject` 取服务，不再直接读宿主对象；`hearth.domain-services` 由插件管理器禁止停用（`SERVICE_BUS_PROTECTED`）。
- 插件宿主在构造领域服务来源时会从 `domainSources` 派生 browser/library/jobs，测试与嵌入方无需重复接线。
- 文档与插件 API 参考的服务列表更新为 16 个 Service。

### 收窄插件类型并移除 hostless 运行回退

- `PLUGIN_TYPES` 只保留 `declarative`、`worker`、`host`；声明 `mcp` / `ui` 会在 manifest 校验阶段得到 `INVALID_PLUGIN_TYPE`。生成计划里的 UI-only 插件改为 `declarative`。
- 删除 `createHostlessRunToolAgentTools` 与 `hostlessDomainSources`：没有插件宿主的调度器嵌入方不再走第二套域工具实现，直接得到空工具面；生产路径始终使用固定 generation 的 `runTools` 贡献。
- 调度器与执行器矩阵测试改用真实 `PluginHost` 夹具，覆盖团队委派与计划阶段的 `agent` 工具；`native-executor` 清理未使用的静态工具导入。
- 文档同步：插件类型、`INVALID_PLUGIN_TYPE` 错误码与无宿主行为说明。

### 插件中心改为中文分组视图

- 插件中心按「能力模式 / 基础能力 / 执行器 / 领域能力 / 已安装插件」分组；每个插件只显示中文名、一句说明、来源与状态，工具、类型、风险、完整 id 收进「详情与更多操作」。
- 第一方插件名与描述改为中文：内置工具、内核服务、领域服务、托管模型、原生提示词、工作区钩子、各领域能力（浏览器/资料库/记忆/目标/MCP/子 Agent 等）、执行器与两种模式。
- 枚举值统一中文：插件类型、风险、来源、激活状态、触发器类型、工作流状态、操作阶段与目标类型；`tool:` / `prompt:` 等技术前缀不再直接展示。
- 操作账本的初始记录、安装、配置、启停、移除与回滚描述改为中文；触发器和操作里的插件 id 优先显示插件名。
- 首次启动的循环依赖修复：把 `builtinPluginManifest` 与原生提示词 id 拆到无依赖模块，避免 `plugin-modes` ↔ `plugin-first-party-runtime` 的 TDZ。
- 升级后首次启动会对比第一方 manifest 的内容哈希；发现变化就重建 generation，避免继续沿用数据库里的旧插件名与旧描述。

### ADR 0011：一切皆插件

- 新增架构决策记录 0011，固化内核边界、宿主不识别插件 ID、generation 不可变与任务固定、模式即贡献、自改闭环、静态装配退役六条决定，并列出失败模式与退出条件。
- ADR 索引与侧栏同步。

### 安装失败矩阵测试

- 新增安装失败矩阵：缺少 `package.json` / `hearth.plugin.json`、非法 manifest、未批准构建脚本、本地来源缺失。每个用例都断言失败后不残留安装 marker，staging 目录被清理，错误码与 `pendingBuilds` 可读。
- 运行时文档同步剩余缺口：registry 超时、断网、tarball 损坏与 Git commit 缺失仍未覆盖。

### 创造模式验收场景补齐

- 白盒验收新增两个中文场景：每天 9 点的定时工作流（cron trigger + workflow）与提示词 + UI 卡片；应用后 trigger、workflow、提示词段和 UI contribution 都出现在固定 generation 中，并自动续跑。
- 新增 probe 失败场景：应用后 probe 失败会回滚，任务 generation 保持不变，不写 `plugin.self_modified`，被拒能力不会出现在工具面。
- 产品文档补充「已验证场景」表，运行时文档的验收状态同步更新。

### 子 Agent 委派工具收敛为 runTools 贡献

- `subagents` 域加入 `runTools`：调度器只准备 `SubagentTaskManager`、预算与授权回调并把句柄挂到 `PluginRunScope`，由插件决定团队模式下暴露哪个委派工具与哪些成员生命周期工具。
- 调度器不再直接向工具面推入 `agent` / `delegate_task` 与 `agent_status` 等工具；标准/创造模式的工具面过滤对委派工具同样生效。
- 无插件宿主的调度器嵌入方（测试与内嵌调用）走 `createHostlessRunToolAgentTools`，用同一批域工厂生成工具，避免两套实现。

### 插件文档补齐

- 新增[编写 Hearth 插件](docs/development/plugin-authoring.md)：manifest 字段、声明式/Worker/宿主三种入口、贡献点、运行期工具工厂与模式、生命周期、调试、诊断码与创造模式自改流程。
- 新增[插件 API 参考](docs/reference/plugin-api.md)：常量、manifest、`HearthPluginContext`、贡献类型、generation、operation、诊断码与 HTTP 入口。
- 侧栏补齐「插件运行时与 Generation」「编写插件」「插件 API 参考」；README 增加插件与模式入口；运行时常量表纳入自改上限与快照保留份数。
- 插件运行时文档同步到最终状态：模式贡献、runTools、能力基线回归、package/lockfile 快照回滚与创造模式续跑。

### 回滚恢复插件包与 lockfile 快照

- 安装与生成代码计划在变更前把 `plugins/installed/` 及其中 lockfile 复制到 `plugins/snapshots/`；快照保留最近 10 份，超过自动清理。
- `rollback` 现在同时恢复旧 generation、插件包目录与 lockfile，operation 的 `rollback.restoredLockfile` 反映真实结果；`PluginChangePlanV1.rollbackPoint.packageSnapshot/lockfileSnapshot` 在应用前写入真实快照路径与摘要。
- 快照缺失或恢复失败时 generation 仍然回滚，并写 `PACKAGE_SNAPSHOT_RESTORE_FAILED` 诊断与 `nextStep`，不静默假装包已恢复。

### 创造模式应用后续跑

- `plugin_customize` 成功提交新 generation 后，宿主把任务 `generation_id` 前移并发出一条 `plugin` 来源的排队补充信息；本轮结束后调度器自动以新 generation 续跑一轮，新工具与提示词立即可用。
- run 期间通过 `retainGeneration()` 持有启动时的 generation，自改不会让在途运行读到已被回收的运行时。
- 同一任务自动自改上限 3 次：超过后 `plugin_customize` 返回 `SELF_MODIFICATION_LIMIT`，要求先向用户确认。
- 新增 `plugin.self_modified` 事件与 operation 审计事件 `plugin.self.modified`；白盒验收覆盖「创建模式应用→任务 generation 前移→续跑拿到新工具」与标准模式不含插件管理工具。

### 标准模式与创造模式端到端可用

- 第一方模式插件 `hearth.mode.standard` 与 `hearth.mode.creation` 随 generation 默认安装；创造模式携带「发现契约 → 计划 → 应用并 probe → 回滚」的闭环提示词，标准模式不暴露 `plugin_manager` / `plugin_customize`。
- 会话设置新增 `capabilityMode`（默认 `standard`），创建任务时写入 `tasks.capability_mode`（schema 49），任务生命周期内固定；未知模式回退到默认工具面并写 notice。
- 运行面按模式过滤工具与提示词：创造模式只保留原生系统提示词与创造说明，标准模式保留全部提示词段；子 Agent 不继承插件管理工具。
- Web 发送区新增模式切换与创造模式提示，插件中心展示已安装模式；`/api/plugins/inspect` 返回模式清单。
- 新增 [标准模式与创造模式](docs/architecture/product/creation-mode.md) 产品文档。

### 模式成为插件贡献

- 新增 `modes` 贡献类型：模式声明工具 include/exclude、提示词段白名单与 `selfModification`。`createPluginAgentTools` 与 prompt 组装按会话选中的模式过滤，`selfModification=false` 的模式看不到 `plugin_manager` / `plugin_customize`，`plugin_inspect` 始终保留。
- generation 的贡献快照与 `plugin_inspect` 输出包含模式描述符（JSON 安全，不含过滤函数）；manifest 校验覆盖模式 id 冲突。

### generation 保留 patch 来源

- generation 快照新增 `orderedBundles`、`patchFiles` 与每个 entry 的 `patchOrigin`：profile 文件丢失时，重启可以从 SQLite 恢复 bundle 顺序和每个 entry 最后被哪一层 patch 修改。
- 恢复过程不重新读取历史 patch 文件，避免磁盘上的 patch 与已经验证过的 generation 不一致；已应用的配置以 generation 中的最终值为准。

### 退役静态装配与 legacy/shadow 运行模式

- `HEARTH_PLUGIN_RUNTIME` 与 `HEARTH_PLUGIN_SHADOW_POLICY` 移除：运行时只有「generation 固定 + 插件贡献」一条路径，设置这两个变量不再改变行为。
- 原生执行器不再自行注入 `createBuiltinTools()`：工具面完全由固定 generation 的贡献决定。内置工具只剩 `hearth.builtin-tools` 一个入口，后台作业与子 Agent 运行改为显式继承 generation 工具面。
- `plugin-shadow.ts` 与运行期 shadow 比较器删除，替换为 `plugin-capability-parity.test.ts`：用冻结基线断言内置工具、域工具、执行器、提示词与 runTools 仍然可达。
- 目标任务的 `get_goal`/`update_goal` 由 goals 域的 runTools 工厂提供，内置同名工具在目标任务中被替换而不是重复；其它任务的行为不变。
- 性能门槛改为单一插件运行时路径的启动与初始工具 schema 预算。

### 运行期域工具改为 runTools 贡献

- 新增 `runTools` 贡献类型：插件注册工厂，manifest 只声明工厂 id，调度器在 run 开始时按任务生成工具。`goals`、`mcp`、`jobs` 三个域迁移到该机制，调度器不再内联拼装目标工具、MCP 工具与后台作业工具。
- 工厂输入包含任务 JSON、输出目录、目标、模式、执行器、团队模式、MCP 选择与取消信号；任务选择的 MCP 服务器仍然只暴露被选中的工具。
- 单个工厂失败只产生一条 notice（`plugin:run-tools:<domain>:<runId>`），其它域继续提供工具，不会让整次运行失败。
- 调度器把 team 模式下的子 Agent 管理器挂到 `PluginRunScope`，jobs 域据此提供 `job_*` 工具；子 Agent 委派工具本身仍由调度器组装。

### 域工具改为 generation 固定贡献

- `personal`、`memory`、`context`、`webSearch`、`browser`、`library`、`skills` 七个域的工具不再由调度器内联拼装，而是由对应 `hearth.domain.*` 插件在挂载时注册为 generation 贡献；禁用某个域插件后，新 generation 不再出现其工具，固定旧 generation 的任务仍可用。
- 新增 `PluginRunScope`：run 开始时登记任务、目标、上下文包、MCP 选择与浏览器会话，工具按 `runId` 解析，run 结束时释放；没有作用域的调用返回结构化 `RUN_SCOPE_MISSING`。
- 工具描述新增 `enabled(surface)` 与 `requiresRunScope`：`web_search`、`expand_ref` 等按任务上下文裁剪可见性，probe 不再对依赖运行期上下文的工具做无意义调用。
- 新增 `plugin-tool-bridge.ts` 统一 `AgentTool` 与插件工具贡献的双向转换，内置工具与域工具共用一套描述符与执行桥。
- 插件宿主初始化推迟到领域服务（含调度器持有的浏览器会话）就绪之后；测试或嵌入方未注入领域服务时，域插件产生 `DOMAIN_SOURCES_UNAVAILABLE` 诊断而不是让 generation 失败。

### 插件宿主拆分与第一方组件解析表

- `plugin-host.ts` 拆成宿主生命周期、generation 挂载、能力 probe 三部分，挂载与 probe 不再与宿主生命周期耦合；文件回到文件大小门禁以内。
- 宿主不再按插件 ID 写 if/else：内置插件经 `FirstPartyComponentRegistry` 解析，未命中时按 manifest 的 `pluginType` 走 declarative、worker 或动态入口。新增内置能力只需要一条注册表项。
- 声明为 `host` 的插件只能由解析表提供组件：没有解析器时在激活阶段产生 `PLUGIN_COMPONENT_UNRESOLVED` 诊断并使该 generation 激活失败（包括 optional entry），不再尝试动态 import。其它类型缺少入口时返回 `PLUGIN_ENTRY_REQUIRED` 而不是普通 `Error`。
- rollback 失败时释放残留的待提交 generation，不再把已挂载 runtime 泄漏到下一次 generation 切换。
- generation 卸载时同时释放该 generation 的 runtime 诊断订阅，不再随 generation 切换累积订阅。

### RAG 检索改进：向量索引增量维护与后台重建

- 向量索引（HNSW）在搜索路径上不再每次从 SQLite 读取全部向量；只有索引缺失或模型变化时才构建，查询结果为空时最多重建一次，不再退化为全表暴力扫描。
- 资料变动后不再让搜索请求等待全量重建：搜索直接使用当前索引，修改经 2 秒防抖在后台重建；只有启动后的第一次搜索会等待索引就绪。
- 从回收站恢复资料会等待重建完成，恢复后的资料可以立即被搜到。
- 重建不再无条件清空向量图：新算出的向量直接加入现有图，被替换或删除的块作为失效点由查询过滤；失效点超过 20% 时在后台整体重建。
- 记忆的创建和更新只重新索引对应节点，并把上级文件夹摘要标记为过期；移入回收站只标记被移除的节点。文件夹、MCP、技能等结构性变化仍整库重建。
- 修复一个竞态：重建期间发生的修改不会因为重建结束时清除标记而丢失；重建失败会保留待处理标记并重试。
- 新增用例覆盖：索引有效时不读全表、索引失效时一次性重建、搜索不等待重建、增量新增与删除后的索引保留、单条记忆变化只重索引该节点。

### 记忆服务拆分为独立模块

- `memory.ts` 的顶部类型与常量移入 `memory-types.ts`，纯检索辅助函数移入 `memory-helpers.ts`，语义召回的向量缓存移入 `memory-embedding-cache.ts`；`memory.ts` 降到 1500 行以内，原有导入路径通过 re-export 保持兼容。
- 拆分不改变行为：memory 与 library 相关的 12 个测试文件、80 个用例全部通过。

### 资料库整合档案与记忆，任务页下线

- 设置里的“档案”和独立的“记忆”页收进资料库：资料库顶部新增“资料 / 档案 / 记忆”三个视图，旧的 `/memory`、`/dossier` 和 `?tab=dossier` 书签会自动跳到新入口。
- 侧栏移除“任务”和“记忆”入口；删除任务列表页、任务详情页及对应路由，运行过程继续在对话里实时展示，不再单独维护一个任务中心。
- 定时任务历史里的跳转改为打开对应对话；侧栏对话不再显示任务状态角标。
- 项目档案不再输出任务统计和“未完成任务”，读取旧档案时会自动清理这些已下线功能的残留内容。

### 定时任务改为描述式触发

- 新建和编辑表单只保留名称、执行器、任务描述与启用开关，不再暴露 Cron 表达式、时区、运行频率和任务类型。
- 任务描述同时写明内容与触发时间，例如“每天 09:00、12:30、18:00 汇总行业动态”；服务端解析成一条或多条 Cron，支持一天多个固定时间点、工作日、周末、每周多日、每月、每小时与固定间隔。
- 旧计划保留已存触发时间；修改描述时按新文本重新解析，解析不到时间会给出示例提示。

### 记忆改为文件真源，偏好与召回闭环

- 每条记忆写入 `<DATA_DIR>/memory/` 下的 Markdown 文件；SQLite 只做可重建索引，首次启动自动迁移并保留数据库备份。
- 新增 `propose_memory` 工具与 `/memory` 页“新建偏好/规则”“记住这条”；模型提案永远是候选，用户确认偏好后自动转为常驻偏好。
- 常驻支持设置/取消、预算与来源展示；召回只按相关性命中，范围不再加分，同一主题去重，支持有用/没用反馈。
- 经验只在有实质结果和步骤时捕获；方法可试用、采纳、回滚，决策写入 `memory/method-trials/` 追加日志。
- 偏好更新走替代而不是冲突；未解决冲突不注入；页面可保留左/右。
- 任务经验只记录非平凡任务，改为“下次怎么做”的结构化模板；可选从相似经验生成方法候选，支持试用、采纳、回滚。
- 备份归档同时包含记忆文件；新增存储信息、重建索引、注入预览、反馈、替代和方法决策接口。

### 档案与工作方式落盘、默认模型生效、对话排序固定

- 项目档案编译时同时写入 `<项目>/.hearth/PROJECT.md`；设置页展示文件路径并支持复制，手工编辑后的内容会被下一次 coding 任务读取。
- 新增项目级 `.hearth/WORKSTYLE.md` 覆盖：存在时优先于全局工作方式，删除后恢复继承；设置页可选择全局或具体项目并显示实际文件路径。
- 保存“默认模型”时把当前优先执行器切换到该档案（协议兼容时），并明确提示切换结果；不再只是“自动绑定候选”。
- 侧栏对话列表改按首条用户消息时间排序，回复、任务状态和标题更新不再把旧对话顶到最前。
- 移除执行器设置里的“子代理停滞告警/自动取消”输入，保留内置 15/60 分钟保护。

### 完全权限修复联网与计划门槛

- `shell` 的联网命令检查改为读取 `fullAccess` / `networkMode=open`，不再因为任务 `networkHosts` 为空而误报“任务没有网络权限”。
- `fetch_url` 在完全权限下允许任意公网域名，不再对 `api.github.com`、`api.open-meteo.com` 等目标报“域名未授权”。
- 构建模式不再拒绝首轮未提交计划的工具调用；运行时自动生成执行清单并继续执行，错误卡片不再出现。

### 构建模式计划不再等待确认，计划工具不再污染对话

- 构建模式下 `submit_plan` 提交步骤后直接继续执行，不再暂停为 `plan_approval`；仅计划模式保留提交后等待确认。
- 模型连续忽略计划门槛时，运行时生成最小计划后继续执行，不再要求用户确认。
- `submit_plan` / `todo_write` / `todo_read` 的工具结果不再渲染为执行步骤；计划与进度只通过 `TodoChecklist` 展示。
- 工具结果和叙述文本中的内部 `<active_plan>` 上下文会被剥离，避免在对话里出现原始 XML。

### 权限模型收敛为唯一完全权限

- 任务权限固定 `danger`：`danger-full-access`、`approvalMode=full`、`networkMode=open`；删除 `workspace` 默认档位、档位夹取与提权路径。
- 删除任务安全视图、`POST /api/tasks/:id/elevate`、`SecurityPanel` 与 `task.permissions.elevated` 写入。
- 修复策略规则 `allow-local-work` 同时声明 `tools` 与 `toolPatterns` 导致 AND 匹配失败、本地命令逐条落回审批的问题；拆成工具规则与交互规则。
- 原生执行器、调度器、目标切换与委派创建统一上报完全权限；旧记录中的窄档位字段读取兼容、运行时忽略。

### Wave 7 — 工具 ACI、token、缓存、检索、记忆

- 工具元数据注册表：31 个内置工具登记 effect/idempotency/resources/approval/audited，未知工具 fail-closed，新增 lint。
- 工具参数修复与 schema coercion：code fence、智能引号、尾逗号、单引号、无引号 key、字符串内换行；类型不匹配才拒绝。
- 统一 token 估算：CJK 每字 1 token，其余 4 字符/token；provider usage 锚点校准，偏差 15% 刷新。
- Prompt cache：Anthropic 最后消息 block 加 `cache_control`；OpenAI 官方域名加 `prompt_cache_key`。
- 延迟工具目录：BM25-lite + 精确名/动词/可选向量 rerank；`tool_search` 发 `tool.selection` 事件，进度落 query/selected/reasons。
- 资料库 HNSW：真实图构建、确定性 level、序列化只存链接；≤3000 chunk 持久化，空索引回退暴力 cosine。
- 记忆混合召回：lexical + 本地 n-gram dense + RRF(k=60)，按 tier 指数衰减；冲突检测与来源视图；新增 `/memory` 检查面板。

### Wave 8 — 模块拆分与行数门禁

- `apps/server/src/app.ts` 4020 → 707 行：schemas、tool-decision、task-security 与 routes-a…d / routes-context 拆到 `app/`。
- `apps/server/src/scheduler.ts` 4861 → 1353 行：loop、run-task、run-attempt、runtime-events、state-machine 拆到 `scheduler/`；状态机 7 条迁移矩阵测试。
- `packages/eventlog/src/database.ts` 5994 → 15 行：`store/` 聚合模块与 `migrations/` 承接；`HearthStore` 继承链保留兼容 API。
- `apps/server/src/native-executor.ts` 2043 → 1091 行：沙箱准备与产物规范化移到 `sandbox/native-sandbox.ts`、`evidence/deliverable-normalization.ts`。
- `apps/web/src/pages/ChatPage.tsx` 3297 → 1486 行：渲染树、展示组件与查询派生状态拆到 `pages/chat/`。
- `packages/core/src/types.ts`、`packages/agent-runtime/src/tools.ts`、`runtime.ts` 按域拆分；公共导出改为 barrel。
- `scripts/check-file-size.mjs` 债务清单清空；`npm run knip` exit 0。

### Wave 9 — 数据、CLI、报告

- `scripts/data/export-trajectories.ts` + `npm run data:export`：事件账本导出 SFT/DPO JSONL，脱敏、schema 校验；DPO 只来自显式 `task.preference`。
- 技术报告：`docs/architecture/system/durable-execution.md`、`docs/architecture/system/cassette-replay.md`。
- 五分钟演示：`docs/guides/demo.md`。

### Wave 10 — 发布审计

- `npm run release:audit` 与 `release:build` 产物审计；0.9.0 安装包与便携 zip 构建完成。
- `docs/releases/install-acceptance.md` 记录静默安装、文件版本与资源落盘核对；签名与干净机验收仍留空。

## 0.9.0 - 2026-11-27

### 团队模式改为执行器原生能力

- “单 Agent / 团队”开关不再只对 Native 生效：Hearth 编排只读成员，Codex 使用原生 multi-agent，DSH 使用原生 Team；界面按负责人显示“Hearth 编排 / Codex 原生 / DSH 原生”。
- 计划模式保留所选团队：规划阶段仍只读，Hearth 注入只读成员、Codex 使用只读原生多 Agent、DSH 使用只读原生 Team，不再强制降级为单 Agent。
- 执行器能力不足时自动降级为单 Agent，并保留 `degraded` 与 `reason`，不再用提示词假装团队已生效。

### Codex 原生多 Agent

- 托管 Codex（0.166.0）启用 `features.multi_agent`，线程上限 4、深度 1；单 Agent 模式显式关闭该 feature。
- 新增 `0.124.0` 版本门槛与 `--version` 探测缓存；版本过低或无法解析时给出“更新执行器”或重试提示。
- Codex SDK 不回传成员事件，界面明确显示“成员不可见”，只使用总量统计，不伪造 roster。

### DSH 原生 Team

- 团队运行时锁 `0.2.2-rc.1`：安装 `agent-team`、`tool-agent-team`、`agent-team-profile` 三个包；设置页新增“安装团队运行时”，失败重试不删除已装 SDK。
- patch 在团队模式插入 `agent-team`（8 成员 / 256 任务）与 `tool-agent-team`（spawn/fork），并禁用 base subagent 与 fork 工具；单 Agent 模式只禁用、不插入。
- 新增 DSH 团队通知与会话树事件映射，成员事件进入 Hearth roster，root session 心跳不算成员。

### 证据、回执与恢复

- `agent.mode` 运行前后各写一条；最终事件包含 `owner`、`guarantee`、`configApplied`、`observed`、`usage`，异常路径带 `failedBeforeOutcome`。
- `run-evidence.json` 的 `agentMode` 取最终事件，可区分“请求团队”和“实际发生了什么”。
- 新增 `subagent.blocked`：blocked 回执不完成计划步骤，只写 note；报告、transcript 与界面都显示真实状态。
- 取消写 `cancelled` 而不是 failed；进程重启后 lost 成员补发一次 `subagent.failed`，界面不再永久转圈。
- 成员事件带 `source` / `parentId` / `depth` / `structured`，roster 按 Hearth、Codex、DSH 分组；无成员时按执行器显示不同空态。

### 兜底与限制

- `todo_write` 超过 30 条时现在显式报错（`isError`），不再静默截断；schema 同步声明 `maxItems: 30`，Todo 清单在达到上限时显示“最多 30 条”提示。
- 子代理停滞策略可配置：执行器设置支持 `subagentStall.warnAfterMs/autoCancelAfterMs`（默认 15/60 分钟）；停滞告警、自动取消与槽位回收按配置生效，团队 roster 显示自动取消阈值。

### 修复

- 修复 0.8.0 计划模式重置工具面后仍保留团队策略的问题。
- 修复构建模式 `requirePlanFirst` 在模型连续未提交计划时自动生成最小计划并继续执行的问题；现在会生成最小计划并暂停为 `waiting_input`，等待用户确认后再继续。
- 修复直读任务被错误要求提交计划的问题：`requirePlanFirst` 跳过 direct-read，runtime 仅在计划工具可用时启用计划闸门；兜底计划文案改为用户可读文本。
- 修复子代理失败报告不看 `signal.aborted`、把取消写成失败的问题。
- 修复 `subagent.completed` 缺少结构化回执、lost 成员不发事件的问题。
- 修复设置页看不到执行器团队能力、DSH 缺包只能靠运行失败才发现的问题。

### 验证

- `npm run typecheck` 通过；模式解析、调度器、子代理、Codex 配置、DSH patch/通知、事件存储测试通过。

## 0.8.0 - 2026-11-27

### 单 Agent / 团队双模式

- 会话设置新增 `agentMode`（`single` / `team`，默认 `single`）；输入框执行器旁新增模式开关，切换会话后仍保留。
- Native 的 `team` 模式由 Hearth 编排只读成员（`explore` / `plan` / `review`），Lead 是唯一写者；`general-purpose` 与隔离写入成员不暴露给团队。
- 并发上限 4、单任务累计 8、深度 2；前台和后台委派统一走 `SubagentTaskManager`，累计上限对两条路径同时生效。
- Codex / DeepSeek Harness 在团队模式下标记为 `executor-managed`，Hearth 不改执行器内部多 agent 能力，界面明确提示编排边界。

### 回执、证据与团队视图

- 成员默认返回 canonical JSON 回执（status/summary/evidence/artifacts/unresolved），也可由 Lead 按次覆盖 schema。
- 子代理证据固定到 `<taskRoot>/.hearth/agents/<childId>/`：transcript、checkpoint、journal、report 与独立 `out/`，避免并行成员互相覆盖。
- 新增 `agent.mode`、`subagent.delegated`、`subagent.completed` / `subagent.failed` 事件；`run-evidence.json` 增加 `agentMode`。
- 任务卡新增团队 roster，展示成员状态、类型、标题、耗时、token、摘要、回执与过程路径；事件存储补齐上述事件类型的投影。
- `agent` 支持 `stepId`：开始时把计划步骤置为 `in_progress`，成功完成，失败只写 note，不把步骤判死。

### 修复与构建

- 修复 `ChatPage.patchSettings` 丢失 `collaborationMode` 的问题。
- `scripts/build-tauri.mjs` 不再硬编码开发者 cargo 路径，改为读取 `HEARTH_CARGO_BIN`。
- 新增模式解析、团队工具面、run-evidence 与计划步骤联动测试；`npm run typecheck`、调度器/子代理回归、事件存储测试通过。

## 0.7.5 - 2026-11-27

### 桌面端拖拽与附件预览

- 桌面窗口关闭 Tauri 的原生拖放接管，从资源管理器把 Markdown、PDF、图片等文件拖进对话即可上传；拖到聊天区任意位置都会出现投放提示，不再只认输入框。
- 粘贴或拖入的图片在输入框上方直接显示缩略图，发送后的消息里也显示图片本体而不是只有文件名；点缩略图可以直接在侧栏预览。

### 预览侧栏

- 预览改成多标签：可以同时打开多个产物/附件，标签上带叉号单独关闭，当前标签高亮；关掉当前标签后回到最后一个仍打开的预览。
- 预览工具条新增「浏览器打开」，用系统默认浏览器打开当前文件；另存到、下载保持不变。

### 会话隔离

- 每个会话保存自己的输入草稿、附件和本轮技能/MCP 选择，切换会话不再串内容。
- 修复切换会话时消息列表沿用上一个会话的问题（此前只有新会话消息更多才会刷新）。

### 微信 IM

- 移除「绑定消息/会话」选项，只保留「绑定项目」；不绑定时消息固定进入自动创建的「微信IM」对话。

### 验证

- `npm run typecheck`、`npm run build -w @hearth/web` 通过；用 Playwright 验证拖拽上传、图片缩略图、多标签预览、标签关闭与会话切换。

## 0.7.4 - 2026-11-27

### 任务失败与重启恢复

- 任务与 run 失败时持久化结构化错误码、错误信息与每个操作的明细，不再只留下一条模糊的报错。
- 执行时间线里直接展示工具失败、重试、停滞与 checkpoint 错误，中途出问题不会静默停住。
- 可恢复任务保留 checkpoint 的续跑引用，重启 Hearth 后对话里会出现“继续”按钮，接着上次的进度干。
- 新增显式的“确认并继续”路径：未知状态的操作按 `USER_RECONCILED` 收尾，不会重复执行导致二次副作用。
- 调度器失败会记录错误码与堆栈，便于排查主机侧问题。

### 微信成为唯一 IM 通道

- 移除飞书接入（约 3600 行代码、设置面板与相关测试），IM 桥接只保留微信 iLink。
- 连接页、侧栏与会话标签按微信单通道整理，设置项更少、链路更短。

### 验证

- 新增调度器、运行恢复、时间线渲染与微信桥接相关测试；`npm run typecheck` 通过。

## 0.7.3 - 2026-11-26

### 微信 / IM 文件真正送达

- 修复“只收到『已把文件发给你』、收不到文件本体”的根因：iLink 微信单文件上限为 25 MB，超出后接口仍返回成功、客户端会静默丢弃；同时单条入站消息后 bot 只能稳定发出少量消息，逐 token 流式输出会把文件消息的额度耗尽。
- 超过 25 MB 的 PPTX / DOCX / XLSX 会自动把内嵌图片重编码为 JPEG、改写 OOXML 关系与 `[Content_Types].xml` 后生成“微信版”附件；页数、文字与版式不变，实测 34.3 MB / 27 页的 PPT 压缩到 5.4 MB 并可在 PowerPoint 正常打开。
- 微信单轮回复固定为最多 3 条：先发文件、再发结果文字；不再把流式增量当成多条消息发送，避免文本挤掉文件。
- 单轮发送加入节流与额度计数；文件与文本之间留出间隔，绕过网关的连发合并和频率控制。超出额度时明确记录原因，不再把“接口返回 200”当成已送达。
- 文件上传前重新校验微信返回的 `ret`；附件为空、超过上限、上传地址缺失都会作为明确错误回报。
- 多个附件会打包成一个 ZIP 再发送；仍超过上限时只发第一个并在结果里说明其余文件去 Hearth 下载。

### 收到消息 → 执行中 → 结果 / 报错

- 微信与 QQ 收到消息后立即回复“正在执行中…”，任务结束后发送最终结果；执行失败回复“执行失败：原因”。
- 桌面端对话在请求开始时显示“正在执行中…”，执行期间持续可见；完成后显示“已完成”，失败显示“执行失败”，并保留一条持久化的错误消息。
- IM 不再逐 token 流式刷屏，只发送一条最终结论，避免用户看到的回复被拆成大量碎片。

### 验证

- 新增 `im-media` 测试：OOXML 图片替换、关系文件改写、超限文件生成“微信版”附件。
- 新增微信单轮 3 条上限与“状态 → 文件 → 结果”顺序测试；`npm run typecheck` 通过。

## 0.7.2 - 2026-11-26

### 对话输入区

- 目标 / 计划模式改为带文字标签的胶囊 chip，点 × 可直接退出；模式状态严格按会话隔离，切到平行会话不再残留。
- 技能与 MCP 选择移到输入框内部，选中的条目以 chip 展示并可单独移除；底部工具条只保留目标 / 计划模式、执行器与模型。
- `/skill` 新增 GitHub 搜索面板，支持搜索一键安装、从地址安装、更新与移除；已安装技能与 MCP 都可以通过 `/` 直接召唤，悬浮显示一句话中文说明。
- 选中的 MCP 在派发前会校验连接状态，技能或 MCP 不可用时直接把原因写回会话，不再静默忽略。
- 资料库为 MCP 节点新增详情卡：查看工具清单与连接状态、启用 / 停用、移除，或直接跳到对话中使用。

### IM 与文件

- 绑定微信 / QQ 后，侧栏在“新对话”下方固定显示“IM 会话”，不随对话列表移动。
- “把桌面的 PPT 发给我”这类请求会真正搜索桌面 / 下载 / 文档 / 项目目录并把文件作为附件返回；IM 侧上传文件本体而不是只发文件名，上传失败会明确提示原因。
- 任务完成时自动把 artifacts 中的交付物复制为对话附件，随 IM 回复一起发送。

### 预览与执行过程

- 工作区预览新增 PPTX（逐页文字卡片）、XLSX / CSV（可滚动表格）、DOCX（段落）、视频与音频内联预览；超过 40 MB 的 Office 文件回退为下载。
- 执行过程折叠时显示最近动作与命令预览，每个步骤行内展示一行命令或文件路径，展开后仍可查看完整命令与输出。

## 0.7.1 - 2026-11-26

### 对话执行

- 聊天消息统一交给所选执行器的 agent harness 执行，旧的 chat 专用执行链路、路由判定与项目聊天分支删除；`routeMode` 仅作为旧客户端兼容参数保留，不再影响处理方式。
- 聊天页移除执行模式切换与两条链路的状态分支，执行过程统一按 harness 事件渲染。
- Goal 重新规划改为重启对应任务并从下一轮继续，保留已有产物、轮次和证据；先安全停止上一轮生成，再按新路线执行。
- Goal/Plan 栏与聊天页按统一执行链路调整，执行中的状态与操作不再走两套逻辑。

### 上下文观测

- 新增 `GET /api/context/metrics/prometheus`，以 Prometheus 文本格式导出压缩、交接、诊断和账本指标；压缩计数可按实验分组，便于接入 Grafana 告警与 A/B 对比。

### 结构化计划与执行清单

- `submit_plan` 升级为一等公民计划结构：`AgentPlan` 的每个步骤带 `state`（pending / in_progress / completed / cancelled），并预留 `owner` / `note` 供多智能体分派使用；`plan` 文本改为可选，只提交 `steps` 也能建计划（由步骤拼出计划文本）。
- 计划提交后回注给模型：运行时在每次模型调用前渲染 `<active_plan>` 上下文块（含每步状态、进度与 owner），只在文本变化时注入，不重复刷屏。`todo_write` 更新状态时按 id 回写计划，两者保持同步；checkpoint 与 compact 上下文都保留计划，恢复执行不丢。
- 计划工具对所有真实交付任务可见：`submit_plan` / `todo_write` / `todo_read` 不再只限于 coding 档案，general 任务同样拿到这些工具；五种任务 profile 的 `directTools` 均直接暴露 `submit_plan`，无需先经 `tool_search` 发现。
- 首轮必须先提交计划：构建模式的多步骤任务若首轮直接调用其它工具，运行时拒绝执行并把要求推回模型；连续忽略则由运行时生成最小计划兜底，保证计划与清单始终有数据。草稿类任务、子代理、计划模式与恢复执行跳过该门槛。
- 运行区域的清单卡片按目标样式重做：可折叠头部显示「N out of M tasks completed」，每项带序号、状态图标，反引号包裹的文件名/命令渲染成代码块；有清单的完成态卡片保持展开，折叠时头部仍显示清单徽标。清单事件只投影待办，不进入步骤轨迹。
- 排查结论：界面始终看不到清单的根因不是前端或事件链，而是模型从未拿到/调用计划工具（`submit_plan` 被权限过滤、`plan` 必填、提示词可被绕过）。端到端测试确认只要调用 `todo_write` 就会发出非空 `todos.updated`，事件链路本身正常。
- 验证：145 个相关测试通过（含 plan 结构、回注、首轮拦截、权限可见性与清单渲染），`npm run typecheck` 通过。设计见 `docs/architecture/product/plan-tracking.md`。

### GLM 思考强度字段匹配

- 修复智谱 GLM 思考强度与界面档位不匹配：原先所有 OpenAI 兼容模型统一只发 `reasoning_effort`，从不发 GLM 必需的 `thinking.type`，导致 GLM-5.x 的档位选择失效或请求被拒。
- 按模型版本映射：GLM-5.3 / 5.4+ 强制 `thinking: enabled` 并把界面六档映射到 `low / high / max`（关闭档降为 `low`，因为这些模型不允许关闭思考）；GLM-5.2 使用其兼容档位 `minimal / medium / high / xhigh`；GLM-5.1 / 4.x 只发送 `thinking` 开关。自定义端点按模型名识别 GLM。
- 验证：`reasoning-fields.test.ts` 扩到 9 个用例覆盖上述版本，`npm run typecheck` 通过。思考强度默认值仍是各模型统一的 `max`，可在模型弹层调整，未写死。

### 思考强度能力接口

- 新增 `POST /api/model-capabilities`：按当前模型配置返回该模型真正接受的思考档位、默认值、是否可关闭思考、原生档位映射与说明文字。能力表（`reasoning-capability.ts`）是请求字段生成与前端展示的唯一真相源，两端不再各写一套映射。
- 模型弹层改为按接口返回的档位渲染按钮：GLM-5.3 / flash 等强制思考模型只显示 `low / 高(high) / max`，不再给出会被降级的无效档位；按钮标注默认值、悬浮显示实际发送的原生值；保存的档位若不被支持会明确提示。
- 能力按模型名 / 端点识别 GLM、DeepSeek、OpenAI 与各协议（Anthropic / Gemini / Responses），无法识别时回退通用档位并说明以服务商为准。
- 验证：`reasoning-capability.test.ts`（8 例）+ 路由测试覆盖能力表、字段一致性与接口返回，相关 123 个测试通过，`npm run typecheck` 通过。

### CI 门禁修复

- 更新任务 profile 的工具预算：`submit_plan` / `todo_write` / `todo_read` 现在是首轮必备直接工具，编码档 20 个、通用档 18 个；仍保留 `tool_search` 发现其余工具。
- 资料库检索注入对话时按会话项目过滤记忆节点，项目记忆不会再被无关会话的 `## 相关资料` 带出。

### 对话层上下文压缩

- 压缩阈值改为按「摘要 + 摘要边界之后的有效消息」计算，不再统计全部历史；压缩一次后不会每轮重复触发。
- `firstKeptMessageId` 为 null（切点处没有聊天消息）时改用 `lastSummarizedAt` 划分有效区间，不再从头重新摘要；聊天历史现在包含边界消息本身。
- token 估算区分中英文：中文字符按 1 token 计、其余按 0.25，截断函数同步按 token 计算；中文对话的预算与阈值不再偏低 2–4 倍。
- 结构化摘要改为按优先级装入预算（目标 → 下一步 → 阻塞 → 待确认 → 约束 → 决策 → 已完成 → 事实），列表条目保留最新，不再从末尾整段截断。
- 摘要模型未返回合法 JSON 时 `summaryData` 置为 null，不再保留与摘要文本脱节的旧结构化数据；`conversation.context.compacted` 事件新增 `structured` 与 `truncated` 字段。
- 分块数超过上限（32 块）时，未摘要的单元保留在有效区间等待下一轮压缩，不再被静默标记为已摘要而丢失。
- 对话层压缩测试从 3 个扩充到 10 个，覆盖上述行为；`npm run typecheck` 通过。
- 设计说明见 `docs/architecture/system/context-management.md`。

## 0.7.0 - 2026-11-25

### 浏览器接管

- 浏览器会话改由固定版本的 `@playwright/mcp` 扩展（`0.0.86`）承载，可直接配对并连接日常 Chrome；扩展不可用或连接失败时回退到 Hearth 受管 profile。
- 当前任务卡新增接管浏览器、继续 Agent、重新连接扩展、关闭浏览器四个操作；控制状态在 `agent`、`awaiting_user`、`user`、`closed`、`unavailable` 之间流转，用户接管期间 Agent 停止页面动作，不会抢回前台。
- 会话按任务保存，跨运行和 Hearth 重启继续存在，直到用户显式关闭或删除任务；归还控制权后控制 epoch 递增，旧元素引用失效，Agent 必须重新读取页面。
- 浏览器工具扩充到 20 个，新增坐标点击/输入、滚动、拖拽、标签页管理、上传、下载、断言和站点配方；`browser_request_takeover` 统一处理登录、验证码和支付确认。
- 审批链路加固：提交、上传、下载逐次审批并按参数指纹绑定授权；动作前后截图与页面摘要写入证据目录；URL 查询参数与已知密钥统一脱敏。
- 移除独立浏览器设置页，配对、连接、接管和关闭都收进当前任务的浏览器卡。

### 设置

- 执行器、模型、数据、连接四个设置面板合并简化：重复说明、分步向导和分散入口收敛为单页字段，公共字段样式抽到 `settings-fields.css`。

### 搜索与 MCP

- `web_search` 零配置可用：无需 Tavily Key 或 SearXNG 实例；按已配置的 Tavily/SearXNG、可选搜索中继（`HEARTH_SEARCH_RELAY_URL`）、Bing RSS、DuckDuckGo、已连接浏览器逐级回退，并可读取前几条正文。
- `/mcp` 可直接搜索官方 Registry、安装到资料库，并为当前任务选择最多 8 个服务器；支持 stdio 与 Streamable HTTP、加密密钥、Schema 校验、超时和崩溃隔离。
- MCP bridge 增加独立运行时与回退路径，Registry 未声明的供应商配置不会被自动猜测。

### 运行时

- 原生执行器的任务内上下文压缩改为在约 80k token 时触发。原先的阈值是窗口的 80%（约 204k token），长任务的每轮请求会一直累积到接近窗口上限，费用随轮数快速增长。
- 通过 `compactTriggerTokens` 选项把触发点换算成现有压缩逻辑可用的窗口参数，不改变 chat 对话层的压缩行为。
- 推理强度新增"关闭"档位（`off`）。DeepSeek 上发送 `thinking: {type: "disabled"}`，其它服务商不发送该字段。
- 修正 `minimal`、`medium` 档位在模型设置加载时被静默改为 `max` 的问题。
- 每次模型调用后发出 `model.timing` 事件，包含本轮耗时、首字延迟和工具调用数，便于定位耗时来源。
- 运行区域内联显示任务清单："已完成 N / 共 M 项"及各步骤状态。待办变化时服务端推送 `todos` 进度事件，清单整体替换。
- `submit_plan` 支持结构化步骤（最多 20 步）。构建模式下提交后步骤写入待办并直接继续执行；超过 20 步时拒绝并要求拆成子任务。计划模式保持原行为。设计见 `docs/architecture/product/plan-tracking.md`。

### 验证

- 同一个长任务两次运行的请求体大小：修复前从 26k 涨到 157k 字符（22 轮，未触发压缩）；修复后在约 100k 字符时压缩，回落到约 15k。两次运行并非严格对照，结论为初步观察。
- `npm run typecheck` 通过；`runtime.test.ts`、`runtime.compact-trigger.test.ts`、`native-executor.test.ts`、`reasoning-fields.test.ts` 等相关用例通过。
- 设计说明见 `docs/architecture/system/context-management.md`；浏览器链路见 `docs/architecture/product/browser.md`。
- 尚未验证：对话层压缩阈值（仍为窗口的 80%）、旧工具输出截断阈值、多样本下的费用对比。仅仅比较了deepseek模型下的“低”和“极高”思考模式，同思考模式下同任务运行时间相差近两倍。

## 0.6.2 - 2026-11-25

### 执行器安装

- Codex 与 DeepSeek Harness 的一键安装改为多源兜底：安装前并行探测 npmmirror、腾讯云镜像和 npm 官方源的延迟，按最快可用源下载；某个源失败后清理半成品并自动切到下一个，全部失败才报错。
- 安装进度会显示当前使用的下载源；新增 `HEARTH_EXECUTOR_NPM_REGISTRY`，可为企业内网或离线环境固定单一镜像。
- 单个源超时下调到 10 分钟、总下载预算 20 分钟，避免国内网络下卡在一个不可用源上。

### 验证

- `npm run typecheck` 通过。
- 排除高负载下计时的 Windows 沙箱用例后，全量 148 个测试文件、1057 项通过、15 项跳过；沙箱 12 项单独运行通过。
- 用官方 Node 22 + npm 10 对 `@openai/codex@0.166.0` 做 npmmirror 解析验证，依赖树可正常安装。

## 0.6.1 - 2026-11-24

### 修复

- 会话标题概括给推理模型留足输出预算，避免思考过程占满 token 后标题为空；历史标题用新的 v3 标记重新回填。
- 新增真实模型验证：`deepseek-flash` 的标题请求原先 48 token 全部耗在推理上，512 token 后可稳定返回“项目目录结构与代码行数分布”这类短标题。

## 0.6.0 - 2026-11-24

### 执行器开箱可用

- Codex 与 DeepSeek Harness 支持在设置页一键下载、安装并启用，运行环境放在 Hearth 数据目录的托管目录，不影响系统全局安装。
- 新增一键模型绑定：优先沿用可用绑定，其次使用当前聊天模型，Codex 自动切换到 Responses 协议；绑定后立即运行真实连通测试。
- 执行器健康检查会区分“程序缺失”“已安装未验证”“可用”，不再把未安装的运行时显示成可用。
- DeepSeek Harness 从托管目录动态加载 SDK，安装后无需重启；已在 Node 22 下验证安装和启动。

### 输入与会话

- 输入框删除回形针、目标、剪贴板三个快捷图标，改为 Codex 风格的 `/plan`、`/goal`、`/attach` 斜杠命令，并与已有技能共用同一个可搜索、可用键盘选择的菜单。
- 新会话标题改由模型概括成 6–14 字的短语，不再截断用户原话；历史自动标题会一次性回填。
- 聊天与任务默认输出更短：先给结论，只保留必要说明、风险和产物路径，必须使用术语时先解释。

### 验证

- `npm run typecheck` 与 `npm run build` 通过。
- 全量测试共 1006 项：989 项通过、15 项跳过；2 项受并发负载影响的计时用例单独重跑后通过（`tools.test.ts`、`test:sandbox`）。
- 发布包包含托管运行时的安装能力；一键安装流程已用独立目录实测。

## 0.4.0 - 2026-11-24

### 持久目标

- 目标模式成为一个目标绑定一个锚点任务、按轮次推进的持久结构：跨多轮、跨宿主重启保留工作区、检查点、产物、轮次记录和累计预算；同一会话最多一个非终态目标。
- 新增目标状态机与准入判定：`draft/active/paused/blocked/awaiting_user/validating/done/failed/cancelled`，独立 `armed` 开关控制是否自动开下一轮；正在验收、等待用户、有未结束轮次、任务未结算、达到轮次/截止/预算、退避或执行器不可用时都不会抢跑。
- 每轮只向同一锚点任务追加内部 `origin: "goal"` follow-up，不产生用户聊天消息；任务预算按当前轮次重新计算，轮次之间继承真实工作区。
- 宿主重启时自动关闭所有非终态目标的 `armed`，把运行中的轮次标记为 `interrupted`，写入 `host_restart`；用户确认后才继续。
- 所有目标写入带 `revision`，HTTP 动作支持 `expectedRevision`，避免旧界面覆盖新的暂停或继续状态。

### 独立验收

- 新增独立验收器：文件存在与 sha256、git 分支/clean/commit、经显式批准的 argv-only 命令、Ajv schema、人工确认和独立模型评审；绝对路径、越界路径、shell、解释器和删除类命令一律拒绝。
- 每轮结束读取 `goal-intent.json`，`complete` 只是请求；缺少证据、评审失败或结果不确定转人工，不会默认通过。
- `reviewPolicy` 支持 `auto`、`human_on_risk`（默认）和 `human_on_complete`；连续验收失败或验收器不可用转 `awaiting_user`。
- 原生执行器只向目标轮次注入 `get_goal` / `update_goal`，不暴露创建目标；宿主管理的目标同时屏蔽旧 `.hearth/goal.json` 的内置目标和完成守卫。

### 控制面与界面

- 新增 `GET/POST /api/goals`、`GET /api/goals/:id`、`POST /api/goals/:id/actions`；聊天请求支持 `goalMode` 与 `goalSettings`，创建目标时绑定任务并启动。
- 新增目标栏和目标设置对话框：显示状态、轮次、下一步，支持暂停、继续、重规划、验收、停止和确认完成；聊天顶部与任务事件同步刷新。
- 新增 `/goal <目标>` 与 `/goal status|pause|resume|stop|replan|complete|approve` 命令。
- SQLite schema 升到 41：`goals` 新列、`goal_rounds` 表与索引，任务 follow-up 增加 `origin`，目标与轮次跨重启重建。

### 文档与验证

- 新增中英文目标模式设计文档、侧边栏入口、README 能力表和交付状态说明。
- 全量 `npm test`：146 个测试文件，991 项通过、15 项跳过、0 失败；新增目标状态机 11 项、GoalService 7 项、验收器 9 项，Eventlog 目标持久化 1 项。
- `npm run typecheck`、`npm run build`、`npm run docs:build` 与 `npm run version:check`（0.4.0）通过。

## 0.3.6 - 2026-11-23

### 抓取与任务稳定性

- 修复打包版 `fetch_url` 全线失败：`turndown-plugin-gfm` 的 CJS/ESM 互操作会让插件变成 `undefined`，现在兼容多种导出形态，插件不可用时仍返回正文，不再让整页抓取报 `plugin must be a Function`。
- `fetch_url` 支持 JSON、纯文本、Markdown 与 XML/RSS，JSON 以带标题的代码块返回；单次结果截断到 200k 字符。
- 工具熔断改为按轮计数：同一轮并行抓取多个来源全部失败只记一次，连续 5 轮失败才停止；未配置网页搜索时不再向模型暴露 `web_search`。
- 发布产物跳过 `out/.hearth` 与 `.git` 内部状态，checkpoint 不再被误算成交付文件，不再出现“产物文件过多：2554 > 1000”。

### 对话与界面

- “新对话”立即创建无项目会话并出现在侧边栏“最近”，不再自动继承上一个项目；已存在的空会话会被复用。
- 侧边栏不再直接显示 Git 分支，分支名移到具体会话标题旁，并支持长名称省略。
- 最终回答强制使用结构化 Markdown：结论先行、短标题分节、列表和表格；渲染层新增分级标题、表格容器、代码块语言栏与复制按钮，并把内容列收窄到 900px。
- 输入框默认高度从 74px 收紧到约 48px，单行垂直居中，随内容增高并在 132px 封顶后内部滚动。
- 设置新增“外观”页：浅色、深色、跟随系统三种模式，立即生效、持久化，并在启动前进应用主题避免闪白。

### 主线同步

- 合入结构化工具审批展示：批准卡片直接呈现工具名、参数摘要与风险提示。
- 合入项目范围的记忆召回：回忆只读取与当前项目关联的资料。
- 合入任务暂停与检查点续跑：聊天与任务时间线新增暂停/继续入口，停止仍是取消。
- 合入从项目会话直接退出到独立新对话的入口，不删除原项目聊天。
- 修复“等待预算”和“已暂停”共用同一个中文标签的问题，并补齐暂停状态的标签测试。

### 验证

- 全量 `npm test`：143 个测试文件、963 项通过、15 项跳过。
- `npm run typecheck` 与 0.3.6 桌面端发布构建通过；打包后的 HTML→Markdown 实测可输出 GFM 表格，不再触发插件错误。

## 0.3.5 - 2026-11-23

### 更轻的前端

- 删除不可达的组件与页面状态模块（`BrowserPanel`、`EmptyState`、`lib/memory`、`lib/task-read-state` 及其测试和 `browser.css`），用入口可达性分析与 `knip` 复核，不改动仍在业务链路上的页面。
- 客户端 API 表面从 200 个方法裁到 106 个，只保留界面真正调用的接口；`api.ts` 从 41KB 降到 25.7KB。后端能力保持不变。
- 合并状态组件与标签表：审批结果标签收进 `ApprovalCard`，删除只服务旧页面的来源、设备、桌面、发件箱、配对等标签；顺带清掉各页面已有的未使用导入和变量。

### 更快、更安静

- 首页只同步加载聊天，连接、上下文、邮件、资料库、引导、设置、计划页改为按需加载；导航悬停或聚焦时预热对应分块。
- 流式回答期间不再逐字重解析整段 Markdown，结束后再加载 Markdown 渲染器；首屏主包从 643KB（gzip 199KB）降到约 315KB（gzip 102KB）。
- 会话、项目、任务的后台轮询改为 30–60 秒，并继续由事件桥失效刷新；空闲时的重复请求明显减少。

### 更清楚的界面

- 输入区移除常驻的“完全权限”徽标；上下文用量只在真正占用后显示百分比。
- 模型思考强度从三档扩展为五档：极简、低、中、高、极高，每一档附一行说明；模型弹层在输入区右侧完整展开。
- 流式请求现在真正携带 `reasoning_effort`（Chat Completions）与 `reasoning.effort`（Responses），聊天不再忽略界面档位。
- 模型档案把上下文窗口和单次最大输出收进“高级参数”；数据设置的存储位置明细默认折叠。
- 新增统一的淡入、弹出、滑入、呼吸与 shimmer 动画，并在 `prefers-reduced-motion` 下全部关闭。

### 验证

- 全量 `npm test`：140 个测试文件、949 项通过、15 项跳过。
- `npm run typecheck`、Web 生产构建通过；Playwright 截图复核首页、模型弹层、设置页、对话与工作区面板。

## 0.3.4 - 2026-11-23

### 运行时稳定

- 恢复轮次、工具调用、Token、时长预算：默认按执行模式设上限，显式传入的预算仍优先；`unlimited` 不再作为产品默认。
- 持久目标的 `maxGoalRounds` 到顶后进入 `waiting_input`，不再静默继续或直接失败。
- 修复 Codex 子进程环境过滤：只有当前 provider 的密钥可以跨边界，其他 `*_API_KEY` / `*_TOKEN` 不再泄漏。
- 工具副作用拆成业务结果与物理清理两条账：`settled` 不再等于“已经清干净”，终态 run 会真正终止已登记的 shell 进程并把结果写回 `run_operations`。
- 恢复闸门会沿父 run 链检查 prepared/dispatched 操作、运行中后台进程和 checkpoint proof；未知副作用不再自动重放。
- 模型响应被截断且携带工具调用时，整批工具调用丢弃，连续 3 次失败；工具入参按 JSON Schema 校验，非法参数只产生 `tool.rejected`，不写操作账本。
- checkpoint proof 增加 `toolsDigest`，工具集变化在恢复时可见。

### 持久操作账本

- 工具调用增加 T1/T2 持久操作合同：`prepare → dispatch → settle`，未结算的操作在下一进程拒绝自动重放。
- 服务端使用 SQLite `run_operations`（最终 schema v40）作为操作事实源；standalone/评测使用 JSONL ledger。
- 工具超时或任务中止会先触发取消；Windows shell 先枚举并终止子进程树，再返回 `unknown`，避免幽灵副作用。
- 本地写记录执行前文件摘要；外部写必须带回执，缺回执按未知处理并停止 run，等待人工核对。

### 单一事件日志

- 服务端 runtime 不再写 JSONL journal；消息、工具结算、checkpoint 和 run 边界统一写入 SQLite `events`（最终 schema v40）。
- checkpoint 文件降级为物化视图：先写 `runtime.checkpoint.snapshot` 事件，`run_checkpoints.event_seq` 记录快照位置；文件损坏时从事件日志重建。
- 恢复时从 checkpoint 的 `event_seq` 之后回放 runtime 消息，旧版 JSONL checkpoint 仍按原路径兼容。

### 宿主生命周期

- 新增 `HostKernel`：宿主租约、`recovering` 阶段和 `draining` 关闭顺序统一管理；恢复完成前 `/api/ready` 返回 503，任务写路由返回 `HOST_NOT_READY`。
- 宿主租约记录 PID 与进程创建时间，避免 PID 复用导致旧锁误判；`/api/health` 暴露当前启动阶段和租约信息。

### Windows 原生沙箱

- 新增 `hearth-native.exe`（C# 编译，无第三方运行时）：AppContainer package SID、workspace/temp ACL 白名单、kill-on-close Job Object、父进程 watchdog。
- `WindowsNativeSandboxProvider` 取代 ACL runner：默认网络拒绝，子进程只能读写工作区与私有 temp；声明 `networkHosts` 时 fail-closed，helper 缺失时同样 fail-closed。
- 移除服务端旧 `windows-acl` runner 与测试；新增 `npm run test:sandbox` 与 Windows CI 门禁。
- 打包脚本把 helper 复制到桌面资源目录；Windows 沙箱测试最终扩到 12 项，覆盖越界写、只读、junction 逃逸、密钥过滤、网络拒绝、Job 关闭杀子进程和 PTY。

### ConPTY 交互式 shell

- `hearth-native.exe` 新增 `pty` 子命令：在 AppContainer 内用 `CreatePseudoConsole` 启动子进程，保留 Job Object 与父进程 watchdog。
- `shell` 支持 `pty: true`、`cols` / `rows`；新增 `shell_input` 与 `shell_resize`，可向运行中的交互式命令输入、回车和调整控制台尺寸。
- 修复 ConPTY 输入抢占：子进程使用 `STARTF_USESTDHANDLES` + `INVALID_HANDLE_VALUE` 且不继承句柄，整行命令和逐字符输入均可靠。

### 持久后台任务

- 新增 SQLite `background_processes`：记录 session、PID、真实进程创建时间、命令、日志路径、task/run、状态与退出码。
- 宿主启动时扫描 `running` 记录：PID + 创建时间匹配才杀进程树，否则按 PID 复用处理；全部标记 `lost`，不留下幽灵后台任务。
- `shell_output` / `shell_wait` / `shell_kill` 在内存会话不存在时回退到持久注册表与日志文件，并向模型明确报告 `lost`。

### 网络与存储

- 网络权限改为显式 `deny | open`：`deny` 默认拒绝；`open` 在 Windows AppContainer 中加入 `internetClient` capability，并写审计事件与 proof。移除了只会失败的 `--network allow` 死参数。
- 重试不再复制整个 `.hearth`，只继承已发布产物与 checkpoint 引用的 tool-results。
- 新增 `npm run storage:prune`：默认预演，按保留期、活跃 run、未结算操作、checkpoint 引用等 pin 规则回收旧 run 和未引用工具输出；设置页可查看最近一次回收路径。
- `background_processes` 收进 schema v40，迁移与备份不再漏表。

### 证据与评测

- 每个终态 run 输出 `run-evidence.json`，包含 task/run/usage、checkpoint 引用、恢复决策、operations/cleanup、artifacts 和 run 链。
- 长跑矩阵从 12 扩到 18：新增 after-prepare、after-dispatch、mid-tool、after-settle、after-checkpoint、after-cleanup 六个崩溃点，各重复 3 次。
- Windows CI 增加长跑门禁。

### 工程

- 版本统一为 0.3.4；新增跨进程 operations、cleanup 单调性和 Windows 沙箱清理稳定性测试。
- 任务列表、任务详情和“需要你”收件箱页面下线，执行轨迹改为对话内联运行卡；主导航收缩为聊天、资料库、Context。
## 0.3.3 - 2026-11-22

### 执行稳定性

- 原生运行时为 shell、读取等工具引入逐工具超时默认值；失败调用按指数退避自动重试，连续 5 次失败后熔断停止，重试次数与总耗时写入工具事件。
- 重试策略与熔断阈值可在执行器配置中调整；支持 `threshold` 别名；工具报错信息在结果为空时不再丢失。
- 降低默认重试数量并修复停止响应：中止当前轮立即生效，聊天界面显示"停止中"指示。

### 原生执行器

- 任务未声明权限时回退到内置工具集，不再因空权限拒绝执行。
- 支持经审批读取工作区之外的文件；调度器直接读文件不再误发产物发布事件。

### 会话

- 运行轨迹中的交付内容只完整展示一次，不再重复刷屏。
- 任务产物预览新增“另存到”：桌面版可用原生文件夹选择框，把产物保存到桌面或任意目录（执行器写入仍限于任务工作区）。

### 首跑验证

- 新增 `npm run first:run`：用当前配置的模型跑一次真实的"读文件 → 写答案 → 跑测试"最小任务，`--fake` 提供离线自检；配套文档《首次运行验证》。

### 工程与发版

- CI 分层：PR 快速门禁、Windows 编译门禁与夜间长稳测试分开调度。
- 新增单一版本真源脚本 `npm run version:sync`，workspace、Cargo、Tauri 与 lockfile 版本自动对齐。
- 0.3.3 起以 GitHub Pre-release 形式发布安装包、便携包与 SHA256 校验和。

### 桌面版首启

- 移除首启数据目录对话框里写死的开发者私有路径；未设置 `HEARTH_EXISTING_ROOT` 时改为原生文件夹选择框，可浏览选择已有数据根目录，或用默认目录新建。
- 移除 Codex 探测的开发机兜底路径；探测顺序为 `HEARTH_CODEX_PATH` → 系统 PATH。

## 0.3.2 - 2026-11-21

### 会话布局

- 会话区域改为 Codex 式全宽居中布局，输入框整合为一张大卡片，权限、执行器、模型与上下文固定在卡片底部。
- 顶部标题栏增加项目图标和产物入口；右侧窄产物栏改为按需覆盖面板，不再永久占用会话宽度。
- 用户消息改为右对齐圆角块，隐藏旧消息时间戳，减少视觉噪音。

### 执行稳定性

- 修复仓库本身有未提交改动时，原生执行器被误判为“修改了代码”而反复运行测试、无法结束的问题。
- 任务未声明期望产物时默认使用 `result.md`，不再因空产物列表在收尾阶段失败。
- 启动时自动恢复因旧预算或任意未知事件类型失败的任务。

### 清理

- 旧任务里的“执行预算 24/24”、预算错误与 `Unknown event type: job.registered` 不再显示在会话中。

## 0.3.1 - 2026-11-21

### 修复

- 原生执行器不再因数 `job.registered` / `job.settled` 事件解析失败；旧任务会自动重新排队继续。
- 彻底关闭自动执行器切换；失败后只提示手动选择，不再静默改用 Codex。
- 移除会话记录中旧预算进度，历史上 `24/24` 的“执行预算”块不再显示。
- 会话布局对齐 Codex：用户消息靠右，执行轨迹铺满内容区，模型与推理信息固定在输入框右下。
- 输入框左下常显“完全权限”。

## 0.3.0 - 2026-11-21

### 完全权限与稳定执行

- 所有任务默认使用完全权限与 `danger-full-access`，原生工具、外部命令、文件读写和网络不再等待审批。
- 移除预算、轮次、Token 上限和时长限制；旧的 `waiting_budget` / `waiting_approval` 任务会自动重新排队。
- 修复中断后“外部副作用状态未知”导致任务永久失败的问题：现在会核对后继续执行。
- 执行器固定为手动选择，默认原生；切换一次后对所有对话生效，不再自动匹配。

### 会话界面

- 会话区加宽到 1120px 并保持居中。
- 显示当前模型名、推理强度和实时上下文占用；推理强度可即时调整并写入模型请求。
- 思考默认开启，上下文窗口默认 328k。
- 移除“不绑定项目”“新建项目”快捷项。
- 项目浏览改为 Windows 原生文件夹对话框，不再使用应用内目录浏览器。

## 0.2.0 - 2026-11-20

### 可信执行

- 任务详情新增逐轮时间线：文件、增删行数、测试、诊断和失败原因。
- 新增按轮回退；回退前校验文件哈希，用户手改默认拒绝，`force` 才覆盖。
- 新增 `workspace` 审批模式：工作区内可逆文件写入自动执行，外部动作仍需审批。

### 浏览器

- 独立 Chrome profile、多标签页、页面快照、稳定元素 ID。
- 打开、读取、点击、输入、按键、等待、提交、标签页、截图、上传、下载、断言和站点配方共 16 个工具。
- 危险提交单独确认；每次动作保存前后截图和页面摘要；完成前必须有通过的页面断言。
- 新增浏览器面板、设置页、域名授权和本地 fixture 端到端测试。

### 记忆与日常使用

- 项目档案 `PROJECT.md` 与工作方式 `WORKSTYLE.md` 自动注入 coding 提示词。
- 新增“需要你”收件箱和每日回顾；22:00–08:00 不生成新通知。
- 新增本地 dogfood 报告和运行控制台 7 天汇总。

### 首次运行与发布

- 首次启动可跑一个真实工具任务；通过后才标记完成，跳过会保留警告。
- Tauri updater 作为可选 feature；签名变量不全时禁用，不产出坏包。
- 发布脚本生成安装包、便携 zip、发布说明、SHA256 校验和和可选 `latest.json`。
- 0.2.0 NSIS 安装包构建通过（30.5 MiB），打包后的服务端通过 `/api/ready` 启动检查。
- 修复打包：Playwright 未声明的 BiDi 依赖改为惰性桩；sandbox 依赖树改为扁平布局，避开 Windows 路径长度限制；构建前清理 Tauri 暂存资源，避免旧的 `server/node_modules` 进入安装包。
- 文档重写、架构图重绘、CI、commitlint、husky 和 PR 模板。

### 已知限制

- 当前模型 key 无权限，真实模型首跑未验收。
- 日常 Chrome 扩展桥未实现；使用独立 Chrome profile。
- 未做干净机安装/卸载、真实飞书/邮件账户验收和 Windows 代码签名。
- 已签名自动更新未实际发布。

## 0.1.0

首个本地优先 MVP：聊天工作台、任务、审批与效果账本、原生/codex/deepseek-harness 执行器、记忆、邮件、飞书、桌面、定时任务、备份和加密恢复。
