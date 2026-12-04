---
title: '验证与门禁'
description: 'Hearth 当前的评测范围、正式消融结果、长跑验证、Terminal-Bench 试跑边界与复现入口。'
outline: [2, 3]
---

# 验证与门禁

<p class="lead">评测用于判断同一批真实任务在不同执行器、运行模式和机制变体下发生了什么变化。主仓库负责运行时、统一证据契约和浏览器评测入口，case、评分、实验与人工复核数据位于独立的 <a href="https://github.com/hearthproject/hearth-eval">hearth-eval</a> 仓库。</p>

## 当前结论

| 验证项 | 结果 | 可以直接支持什么 |
| --- | --- | --- |
| 机制消融矩阵 | 120/120 终态，86 passed、10 failed、24 needs_review | 当前代码在单网关、单模型、10 题 × 3 次口径下的机制表现 |
| 操作账本 RQ1 | 配对差 +0.9 pp，95% CI -1.7 到 +3.9 pp | 没有证明账本降低重复副作用 |
| 延迟工具目录 RQ2 | 输入 token 与成本增加，通过率点估计下降 | 明确负结果 |
| 上下文压缩 RQ3 | 正式矩阵 0 次；2026-12-03 受控实验 28 vs 33 次 | 6 对实验未证明 token 或通过率收益 |
| 600–900 秒真实轨迹 | 2 条 `needs_review` | 四阶段 scrypt，objective 与 judge 100 |
| Native / Desktop 多样本 | Native 3/9，Desktop 2/10 strict | 单 provider，resolved 分别为 3/7 和 2/9 |
| 已知根因诊断 | 原始 accuracy 4/5，证据引用 25/25 | 5 个有效样本，1 个 unavailable |
| 离线长跑矩阵 | 18/18 通过 | 检查点、重启、供应商错误、截断、大输出、工具目录、目标、子 Agent 等控制面行为 |
| Hearth Terminal-Bench | official-flow 8/10、0 exceptions；兼容复跑 2/2 | 10/10 只能作为 compatibility aggregate |
| Codex 参考兼容子集 | 5/5、reward 1、0 exceptions | 本地兼容基线，不代表官方原样全量成绩 |
| Codex 官方五题尝试 | 0 valid reward、5 infrastructure error | 外部 service 阻断，不计算模型通过率 |
| 人工校准材料 | 30/30 产物与 Judge 完成；作者和独立评审均为 0/30 | κ、false pass 与 false fail 仍不可计算 |

## 长跑验收

最新本地记录见[Agent 执行框架长跑验收矩阵（2026-12-03）](/archive/evidence/harness-longrun-2026-12-03)。该矩阵使用确定性 fake model，不访问网络，不产生模型质量分数。它覆盖 500 轮、连续重启、检查点磁盘失败、429/5xx 重试、长度续写、20MB 工具输出、100 个工具、目标验证、子 Agent 停滞、压缩、完成门禁和六个崩溃点。

## 复现命令

```bash
npm run bench:fixture
npm run bench:build
npm run bench:harbor-test
npm run test:longrun
npm run demo:crash
npm run docs:build
```

真实的 120 次消融、Terminal-Bench 数据集和人工 review 位于 `hearth-eval`。两侧仓库必须记录相同代码提交、模型、网关、预算与数据版本，不能只保存一个通过率。

## 不能对外声称的内容

- 不能把 `120/120` 终态写成 `120/120` 通过，终态中还包含 10 个失败和 24 个待复核。
- 不能写操作账本已经降低重复副作用，也不能写上下文压缩已经稳定节省 token。
- 不能把 Hearth compatibility aggregate 10/10 写成官方原样 10/10，也不能把 official-flow 8/10 隐去。
- 不能把 Codex 兼容子集 5/5 写成官方 Terminal-Bench 全量参考。
- 没有作者和独立评审完成 30 条盲评前，不能报告 judge-human κ 或 false pass/fail。
- 不能把 fixture、fake model、单元测试或历史小样本结果当成真实模型能力分数。
