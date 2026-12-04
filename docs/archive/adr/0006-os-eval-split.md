---
title: '架构决策 0006：运行时与评测分仓'
status: archived
---

# 架构决策 0006：运行时与评测分仓

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

## 背景

`hearth-os` 是产品运行时，`hearth-eval` 是评测控制面。早期把评测 Agent 塞在 eval 里，导致 eval 自带 Agent 很薄、评测口径与产品行为脱节；两个仓库又有重复的模型客户端和 schema。

## 决策

1. `hearth-os` 负责可恢复执行、工具、沙箱、上下文、多执行器。
2. `hearth-eval` 负责 case catalog、grader、judge、统计、benchmark 导入与报告。
3. 两者通过稳定 JSON 契约连接：`run-agent` 输出 run manifest + trace + artifacts；eval 不直接 import OS 内部代码。
4. eval 自带 native agent 只作为 baseline，不再承担主执行器；主结果用 Hearth OS adapter。

## 影响

- 跨仓契约需要版本化和 contract test，不能靠 workspace 软链。
- eval 可以独立发布 CLI，但也必须接受 OS 版本差异。
- 不允许在 eval 里复制 OS 的 ledger/checkpoint 逻辑。

## 退出条件

当跨仓契约稳定到可以单独发 npm 包时，再把 adapter 抽成公共 SDK；当前不做。


