---
title: "2026-12-03 本机续测交付摘要"
description: "Hearth OS 对新增长程、Native、桌面、压缩、诊断和 Terminal-Bench 尝试的交付摘要。"
outline: [2, 3]
---

# 2026-12-03 本机续测交付摘要

本页汇总 Hearth OS 在 2026-12-03 新增评测中的运行时结果。逐 run 证据、哈希 manifest 和完整分析位于 [`hearth-eval` 的续测报告](https://github.com/hearthproject/hearth-eval/blob/main/docs/reports/on-machine-continuation-2026-12-03.md)。2026-12-02 的正式 120-run 矩阵保持冻结，本轮没有覆盖或追加到该矩阵。

## 结果

| 项目 | 当前结果 | 边界 |
| --- | --- | --- |
| 600–900 秒长程轨迹 | 2 条 `needs_review`，分别为 746,424 ms 和 748,184 ms | 四阶段 scrypt 共 1,600 轮，objective 与 judge 均 100，不计 strict pass |
| Native 同 provider 多样本 | 3 passed / 4 failed / 2 needs_review | strict 3/9，resolved 3/7，派生成本 `$0.0200007` |
| Desktop 多样本 | 2 passed / 7 failed / 1 needs_review | strict 2/10，resolved 2/9，manifest 合计 `$0.075783` |
| 受控压缩收益 | baseline 0/6，compaction 0/6 strict | 6 对，输入差 -19,388（-52,854 到 +5,662），成本差 -$0.001856（-$0.011690 到 +$0.004354） |
| 已知根因诊断 | 原始 primary accuracy 4/5，证据引用 25/25 | 5 有效样本，1 unavailable，标签修订后 5/5 |
| 官方 Codex 五题 | 0 valid reward，5 infrastructure error | `blocked_by_external_service`，token/cost/pass rate 均为 null |
| Terminal-Bench 89 题 | `89×1` 与 `89×5` 本机不可行 | 压缩镜像 20.968GB，保守解压投影 76.999GB，测量时剩余 34.05GB |

两条长程轨迹都是真实计算任务。每阶段执行 400 轮 scrypt，四个阶段的 elapsed time 分别约为 693 秒和 705 秒，另有 stage 文件和 command verifier 校验结果。任务状态为 `needs_review`，不能写成 strict passed。

## 新增 Experiment ID

- `EXP-20261202141110-43c264`
- `EXP-20261203000732-1e922c`
- `EXP-20261203002438-a3193a`
- `EXP-20261203002824-abfd32`
- `EXP-20261203003700-031f0d`
- `EXP-20261203004507-c70c43`
- `EXP-20261203060855-74ea9a`
- `EXP-20261203-TB21-CODEX5-01`

关键 run ID 包括 `13fd997f-da62-4174-824c-af1ee635d3f2`、`c6a1973e-a278-4303-ad31-f0751ffe4087` 和 `a6056e66-7876-4e43-ac35-220d66c17e6c`。其余逐 run ID 在 `hearth-eval` 的 `docs/evidence/on-machine-runs-2026-12-03.csv`。

## 桌面 Markdown 与 CSV

确定性测试现覆盖 Markdown 标题失败注入与一次修复、CSV 列名重排、缺列拒绝、坏引号拒绝、重复交付和重启幂等重放。交付字节用 SHA-256 回读核验，失败反馈进入下一次尝试。真实 Desktop 多样本同时报告 strict 与 resolved 口径，不把 `needs_review` 折成失败。

## 官方边界

Harbor job `86049ea0-da75-4b95-833d-12c4459dc3d3` 的五个官方 Codex trial 都在 agent execution 和 verifier 之前终止。三条为 360 秒 agent setup timeout，一条为 apt 502，一条为 apt 网络连接失败，共 8 次 retry。该结果只证明外部安装链路受阻，不能用 0/5 表示模型准确率。

Terminal-Bench 官方 89 题的可行性已通过全部 89 个镜像 metadata 和五题本地解压实测估算。结果为本机不可执行，因此没有启动 89 题任务。更大的 Linux 主机和明确预算仍是后续条件。

## 证据与分类

脱敏归档位于 `hearth-eval/docs/evidence/archives/`。六个新 ZIP 已独立解压，321 条内部 SHA-256 全部匹配，预定义敏感模式 0 命中。归档等级为脱敏证据归档，不代表所有原始 trace、二进制、数据库和未脱敏日志都已发布。

- **Completed:** 两组长程轨迹、Native 多样本、Desktop 多样本及恢复测试、受控压缩、已知根因诊断、官方五题基础设施尝试、89 题可行性、脱敏证据归档。
- **Blocked by human:** 作者评审 0/30，独立评审 0/30，正式 registry 发布和外部 issue/PR 授权。
- **Blocked by external service:** 官方 Codex 五题安装与网络阶段。
- **Not feasible on this machine:** Terminal-Bench official `89×1` 和 `89×5`。
