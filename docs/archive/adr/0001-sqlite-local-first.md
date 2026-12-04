---
title: '架构决策 0001：SQLite 本地优先与仓库边界'
status: archived
---

# 架构决策 0001：SQLite 本地优先与仓库边界

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

## 背景

Hearth 是本地优先的个人 Agent OS，安装包要能离线运行，用户数据默认不出机器。早期直接在 `HearthStore` 里写 SQL，导致 7000 行的 god object、迁移不可回滚、测试只能整库起。

## 决策

1. 默认部署仍是单机、单写者 SQLite；不假装生产级多租户。
2. 所有 SQL 收口到 `store/` 下的 repository 接口；service 层不得直接拼 SQL。
3. 迁移分文件、带 `up/down`，启动时校验 schema 版本；升级前自动备份。
4. 允许未来替换 Postgres，但必须新增 ADR，不在当前交付里做半成品适配。

## 影响

- 单机吞吐有上限；并发写靠队列和 lease，不靠数据库行锁。
- repository 抽象会增加一层转发，但让测试可以用内存实现，也让 god file 可拆。
- 跨进程多实例仍受 SQLite 写锁限制；需要横向扩展时走 worker 协议，不共享数据库文件。

## 退出条件

当出现“多机共享同一任务队列”的真实需求，且 worker 协议无法满足时，再评估 Postgres/Kafka 方案。


