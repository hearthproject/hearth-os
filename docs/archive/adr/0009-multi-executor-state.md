---
title: '架构决策 0009：多执行器共用任务状态机'
status: archived
---

# 架构决策 0009：多执行器共用任务状态机

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

## 背景

Hearth 支持 native / Codex / DeepSeek Harness 三种执行器。早期执行器各自维护状态，切换时会丢 checkpoint、丢审批、丢预算；评测也无法区分“同一任务换执行器”与“换任务”。

## 决策

1. 任务状态机在 scheduler，执行器只实现 `execute(request) → result` 的适配层。
2. 任务记录保留 executor、permission profile、budget、checkpoint、handoff packet；切换执行器不重置任务。
3. 执行器返回统一 result schema；不允许执行器直接写数据库。
4. 评测 manifest 记录 executor，并在对比时把“换执行器”视为一个变量，不混为模型能力。

## 影响

- 执行器适配层变薄，但 scheduler 责任更重；需要状态机测试矩阵。
- Codex/DeepSeek 的特有能力要降级为可选字段，不能破坏统一契约。
- 跨执行器恢复必须重新验证 checkpoint，不能假设另一个执行器能读懂。

## 退出条件

当新增第四种执行器时，只允许新增 adapter + contract test，不允许改任务状态机语义。


