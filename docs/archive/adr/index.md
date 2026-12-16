---
title: '架构决策记录'
status: archived
---

# 架构决策记录

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

本目录记录 Hearth 的长期架构决策。每条 ADR 只回答三件事：当时面对什么问题、选了哪条路、代价和退出条件是什么。代码改动如果违反 ADR，必须先新增或修订 ADR，再改代码。

| ADR | 决策 | 状态 |
|---|---|---|
| [0001](/archive/adr/0001-sqlite-local-first) | SQLite local-first，单写者，repository 边界 | Accepted |
| [0002](/archive/adr/0002-operation-ledger) | 外部副作用四阶段 ledger | Accepted |
| [0003](/archive/adr/0003-cassette-replay) | 内容寻址 cassette 与 strict replay | Accepted |
| [0004](/archive/adr/0004-permission-profiles) | policy-as-code 的权限 profile | Accepted |
| [0005](/archive/adr/0005-cross-platform-sandbox) | 跨平台沙箱与 fail-closed | Accepted |
| [0006](/archive/adr/0006-os-eval-split) | OS 运行时与评测控制面分仓 | Accepted |
| [0007](/archive/adr/0007-result-based-verification) | 结果型 verifier 与 needs_review 口径 | Accepted |
| [0008](/archive/adr/0008-benchmark-provenance) | benchmark provenance 与禁止伪造 | Accepted |
| [0009](/archive/adr/0009-multi-executor-state) | 多执行器共用任务状态机 | Accepted |
| [0010](/archive/adr/0010-refactor-sequence) | God file 拆分顺序与兼容 facade | Accepted |
| [0011](/archive/adr/0011-everything-is-a-plugin) | 一切皆插件：generation 固定、模式即贡献、自改闭环 | Accepted |

## 写 ADR 的规则

- 编号只增不改；推翻旧决策时新增 ADR，并在旧 ADR 顶部标 `Superseded by ADR-XXXX`。
- 必须有 `Context / Decision / Consequences / Exit criteria` 四段。
- 涉及安全、数据、评测口径的 ADR 必须写失败模式和回滚方式。
- ADR 不写实现细节；当前实现写在 `architecture/product/`、`architecture/system/` 或代码注释。



