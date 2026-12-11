---
title: 源码实现
description: 按运行时模块说明 Hearth OS 的代码结构、状态机与边界。
---

# 源码实现

本分类回答“代码怎么实现”，面向修改和排查运行时的读者。产品目标与取舍放在[产品设计](../product/index.md)。

- [Agent 运行时](./agent-runtime.md)
- [审批、接管与外部副作用](./approvals-and-effects.md)
- [Cassette 重放](./cassette-replay.md)
- [微信与设备接入](./channels.md)
- [上下文管理](./context-management.md)
- [数据源与联网](./data-sources.md)
- [领域契约与状态机](./domain-contracts.md)
- [持久执行与恢复](./durable-execution.md)
- [前端架构](./frontend.md)
- [意图识别与执行器路由](./intent-routing.md)
- [知识本体与指代消解](./knowledge-ontology.md)
- [MCP 与任务委派](./mcp-and-delegation.md)
- [模型接入与执行器适配](./model-and-executors.md)
- [插件运行时与 Generation](./plugin-runtime.md)
- [可观测性与首次引导](./observability-and-onboarding.md)
- [运行时操作与恢复闸门](./runtime-operations.md)
- [任务执行调度器](./scheduler.md)
- [服务组装与 API 接入](./service-and-api.md)
- [定时任务](./scheduled-jobs.md)
- [存储与数据生命周期](./storage.md)
- [工作区隔离与产物](./workspaces-and-artifacts.md)

跨模块的安全威胁与资产边界见[威胁模型](../threat-model.md)。

