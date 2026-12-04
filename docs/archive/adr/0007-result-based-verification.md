---
title: '架构决策 0007：结果型验证与待复核口径'
status: archived
---

# 架构决策 0007：结果型验证与待复核口径

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

## 背景

旧评测存在三类失真：
1. CODE case 让 Agent 自己写 `report.json.testsPassed=true`，runner 信报告不跑测试。
2. `needs_review` 被当成失败，压低通过率。
3. grader 异常和任务失败混在一起，无法区分“模型不行”与“评测器坏了”。

## 决策

1. 验证只信可执行结果：command exit code、artifact 内容、state diff、trace invariant；自报字段一律降级为提示。
2. `needs_review`、`grader_error` 单列，不进 passRate 分母；passRate = passed / scored。
3. 汇总必须给 Wilson 95% 区间、pass@k、样本数；小样本不给“能力结论”。
4. live case 默认不跑；offline fixture 必须能覆盖同一 grader 路径。

## 影响

- 旧实验数字不能直接与新口径比较，UI 必须标 `legacy_metrics`。
- 每个 case 要提供可执行验证，编写成本上升。
- Judge 不再能“一票通过”；不确定时进入 needs_review，而不是硬判。

## 退出条件

当某类任务确实无法结果化验证时，才允许 Judge-only，但必须在 case 上标 `judge_only` 并单列，不混入主通过率。


