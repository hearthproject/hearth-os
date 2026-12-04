---
title: '架构决策 0008：基准来源与禁止伪造'
status: archived
---

# 架构决策 0008：基准来源与禁止伪造

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

## 背景

公开 benchmark 成绩是最强证据，但也最容易造假：不同数据集版本、不同 prompt、不同模型、不同预算都能被混在一起。本项目本轮明确不跑真实 benchmark，因此更不能写“通过率”。

## 决策

1. 所有报告必须有 `provenance`：`synthetic_fixture` / `real_run`；没有 provenance 的报告不能进 UI 主榜。
2. `synthetic_fixture` 只能证明“链路可用”，不能证明“模型能力”；UI 用黄色标签，README 禁止写成通过率。
3. 真实 run 必须记录 dataset digest、harness commit、model、pricing、并发、seed、预算。
4. 真实 run 默认被代码闸拒绝，必须显式 `HEARTH_ALLOW_REAL_BENCH=1`；CI 永不设置。
5. 历史 12/30 等旧数字只作为失败分类材料，不作为当前能力。

## 影响

- 本轮没有对外跑分数字；面试叙事必须靠机制与 fixture 证据，而不是分数。
- 用户后续可一键跑真实数据，但需要自己承担成本与时间。
- 任何“优化了 X%”的说法都必须附带同口径 before/after 报告。

## 退出条件

真实 run 产出报告并通过复核后，才可把对应条目从 `real_run_pending` 改为 `real_run`；不得手改。


