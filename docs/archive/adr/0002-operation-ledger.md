---
title: '架构决策 0002：外部副作用四阶段账本'
status: archived
---

# 架构决策 0002：外部副作用四阶段账本

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

## 背景

Agent 调工具会产生不可回滚的外部副作用（发邮件、建日历、提交代码、转账）。崩溃可能发生在“请求已发出、响应未收到”之间。简单重试会造成重复副作用；不重试会丢任务。

## 决策

每个有外部副作用的 operation 必须经过四阶段：

1. `prepare`：记录 intent、参数摘要、幂等键、资源。
2. `dispatch`：记录“即将发出”，落盘后再真正调用。
3. `settle`：记录结果或明确失败。
4. `unknown`：dispatch 后崩溃/超时，进入 unknown，不自动重放。

恢复规则：
- 只有 `prepare` 且可证明未 dispatch 的操作可安全重放。
- `unknown` 必须走 receipt/对账/人工确认，不得猜。
- effect 分级：pure / workspace / external / destructive；destructive 必须审批绑定 revision。

## 影响

- 每次工具调用多两次写盘，延迟增加，但崩溃语义可解释。
- 需要为每个外部工具实现幂等键和 receipt schema。
- 测试必须覆盖 6 个 crash point，而不是只测 happy path。

## 退出条件

如果某个工具无法提供幂等键或 receipt，它只能以 `unknown` 结束，不能进入自动恢复。


