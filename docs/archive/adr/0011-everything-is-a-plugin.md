---
title: '架构决策 0011：一切皆插件'
status: accepted
---

# 架构决策 0011：一切皆插件

## Context

Hearth 早期把工具目录、执行器、提示词、领域工具和 UI 槽位分散在调度器、应用组装和 Web 宿主里。插件系统虽然存在，但运行时同时保留「静态装配」和「插件 generation」两条路径，另有一个只在测试里使用的 legacy/shadow 开关。由此产生四个问题：

1. 同一个能力有两套事实源。静态装配能用的工具，generation 未必声明；插件禁用后工具是否可用取决于代码分支，而不是 generation 快照。
2. 新增能力需要改调度器、提示词组装和工具过滤多处；第三方无法只靠插件扩展。
3. 「标准/创造」这类产品模式如果写进宿主分支，每加一种模式都要改三处运行时逻辑。
4. 创造模式要求 Agent 一句话改造自身：应用后要能继续用新能力，失败要能回到应用前状态。静态装配和缺失的包快照让这两点都无法保证。

## Decision

1. **内核只保留不可替换的安全与持久化能力**：事件账本、任务持久化、operation 账本、检查点恢复、租约、epoch fencing、审批、副作用账本、对账、取消、预算、子 Agent 清理、handoff、密钥库、Plugin Manager 与 generation 发布器。其余能力全部是 generation 固定的插件贡献。
2. **宿主不按插件 ID 写分支**。内置能力由第一方组件解析表提供组件，其他插件按 manifest 的 `pluginType` 走声明式、Worker 或动态入口。声明为宿主代码却没有解析器的插件在激活阶段失败，不允许靠 manifest 自我提权。
3. **generation 不可变，任务固定 generation**。配置或插件变化产生新 generation；运行中的任务继续使用启动时的 generation，直到引用归零才回收。切换 generation 不改变在途任务的工具、提示词或执行器。
4. **模式是贡献而不是分支**。工具白名单/黑名单、提示词白名单与是否允许自改都由 `modes` 贡献声明；会话选择模式，任务记录模式，run 期按模式过滤能力面。新增模式不需要改宿主。
5. **自改走统一闭环**：发现真实契约 → 生成可审计计划 → 预检 → 应用并真实 probe。成功则把任务前移到新 generation 并自动续跑；失败回滚 generation、插件包与 lockfile 快照。同一任务自动自改有次数上限。
6. **保留单一运行路径**。静态装配、legacy、shadow 运行模式和对应环境变量全部退役；能力回归由冻结的能力基线测试承担，而不是运行期比较器。

## Consequences

- 运行时只有一条路径，排查问题时只需要看固定 generation 与 operation 账本。
- 插件作者可以扩展工具、运行期工具工厂、模式、模型、执行器、提示词、路由、UI、触发器和 workflow，但不能接触内核账本、审批、持久化或密钥。
- 宿主代码型插件必须显式注册组件或获得宿主代码审批；这提高了接入成本，换来的是「manifest 不能声明进进程」。
- Worker 插件提供故障与生命周期隔离，不是恶意代码沙箱；需要更强隔离时必须另立 ADR。
- 模式过滤发生在 run 期，会话切换模式不会产生新 generation；未知模式回退到默认面并写 notice。
- 创造模式的能力变更会产生新 generation、包快照和续跑记录，存储与审计开销高于普通任务。
- 升级旧 profile 时，已删除的 legacy/shadow 环境变量不再生效；需要回滚时使用 generation 历史与 operation 回滚，而不是重启开关。

## Failure modes（失败与回滚）

| 失败 | 行为 |
|---|---|
| 宿主型插件没有组件解析器 | 激活失败并写 `PLUGIN_COMPONENT_UNRESOLVED`，generation 不提交 |
| 选中的模式不在 generation 中 | run 期回退默认工具面并写 notice，不放开自改能力 |
| 计划基于过期 generation | 预检拒绝 `STALE_GENERATION`，不执行任何变更 |
| 应用后 probe 失败 | 自动回滚 generation，任务 generation 不前进，不写续跑记录 |
| 插件包快照缺失或恢复失败 | generation 仍回滚，写 `PACKAGE_SNAPSHOT_RESTORE_FAILED` 并给出 `nextStep` |
| 同一任务反复自改 | 达到上限后返回 `SELF_MODIFICATION_LIMIT`，要求向用户确认 |
| 运行中的任务遇到新 generation | 继续使用旧 generation；旧 generation 在 run 结束前保持存活 |

## Exit criteria

- 运行路径上不再有静态能力装配；legacy/shadow 模式与相关环境变量已删除。
- 能力基线测试覆盖改造前由静态装配提供的工具、执行器、提示词、域工具与运行期工具工厂。
- 标准模式与创造模式由贡献驱动，标准模式不暴露插件管理工具。
- 创造模式白盒验收覆盖「新增工具」「定时工作流」「提示词/UI」三类需求与 probe 失败回滚。
- 回滚能恢复 generation、插件包与 lockfile 快照，并如实报告 `restoredLockfile`。
