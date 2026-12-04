---
title: '架构决策 0004：权限配置即代码'
status: archived
---

# 架构决策 0004：权限配置即代码

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

## 背景

早期服务层为了“能跑”，在创建任务时强制 `fullAccess + approvalMode=full + networkMode=open`，与 README 的“默认 workspace-write + 审批”直接冲突。这是最伤信任的缺陷。

## 决策

1. 权限是任务的一等字段 `PermissionProfile`，默认 `workspace`：workspace-write、on-request、network deny。
2. 任何提升必须显式：用户操作 → 审批 ticket → 绑定任务 revision → 写 `permissions.elevated` 审计事件。
3. Scheduler 不得覆盖任务权限；Executor 不得隐式 fullAccess；工具不得自行扩权。
4. 权限与工具白名单、读写根、网络 host allowlist 一起生效；不支持的能力 fail-closed。

## 影响

- 默认体验会多一次审批，但这是安全产品的必要成本。
- 旧任务需要迁移：没有 profile 的任务按 workspace 处理，不按 fullAccess。
- UI 必须展示当前 profile 和提升记录，否则用户无法判断风险。

## 退出条件

当某个后台任务确实需要无人值守的全权限，只能通过显式的“受信任务”配置 + 审计，不允许代码默认。


