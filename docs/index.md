---
title: 'Hearth OS 文档'
description: 单用户、自托管、可恢复的个人 Agent 运行时文档。
---

# Hearth OS 文档

Hearth OS 是一个单用户、自托管的个人 Agent 运行时。它把用户目标变成可恢复、可审计、可复核的任务，并把模型、工具、权限、产物和外部回执留在本机。

本站只提供阅读，不包含在线演示、交互式运行或后台服务。代码、命令和当前行为以仓库 `main` 为准。

## 从哪里开始

| 你想了解 | 先读 |
|---|---|
| 产品是什么、边界在哪 | [产品定位与总体介绍](./getting-started/overview.md) |
| 怎么安装和启动 | [安装与环境准备](./getting-started/install.md) |
| 第一个任务怎么跑 | [启动与第一个任务](./getting-started/quick-start.md) |
| 代码怎么组织 | [源码实现](./architecture/system/index.md) |
| 怎么改代码、跑测试 | [开发](./development/index.md) |
| 怎么部署和观察 | [运维](./operations/index.md) |
| 当前版本能声称什么 | [当前交付状态](./releases/status.md) |

## 仓库边界

Hearth OS 负责运行时、单元/集成/契约测试、崩溃恢复矩阵、`scenarios/` 下 24 个白盒场景（P0 14、P1 10，默认 72 次运行）、Harbor installed-agent 适配，以及 `/api/eval/*` 桥接端点。

题库、holdout、评分器、实验编排、SQLite、评测台、人工复核、公开 Benchmark 导入和外部 Agent 评测属于 [hearth-eval](https://hearthproject.github.io/hearth-eval/)。两侧只通过 `@hearth/eval-contract` 的版本化 schema 和 JSON/HTTP 通信，不 import 对方源码。

## 文档约定

- 站点可见标题与正文使用中文；代码标识符、API、命令和外部产品名保留英文。
- 文件名使用英文 kebab-case，便于链接和跨平台构建。
- 产品设计解释“为什么”，源码实现解释“代码现在怎么跑”。两者冲突时以源码为准。
- 历史 ADR、旧验收和过期实验放在[归档](./archive/index.md)，不代表当前实现。
