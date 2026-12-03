---
title: "当前交付状态"
description: "2026-12-03 的代码、自动测试、真实评测结果与明确留空项。"
outline: [2, 3]
---

# 当前交付状态

核对日期：2026-12-03，目标版本 `0.9.0` 预发布。本文只记录当前 `main` 可复现的事实，不把页面存在或计划描述当成交付结果。

## 这一版已经具备什么

- **任务与恢复：** 任务、运行、轮次、工具调用、审批、检查点与操作账本进入同一条持久链路；未结算操作在下一进程拒绝自动重放。
- **多执行器：** Native、Codex、DeepSeek Harness 共用任务与证据协议；团队模式按执行器能力启用或显式降级。
- **运行隔离：** Windows AppContainer、Docker 沙箱、ConPTY、后台进程与进程树清理形成可测试边界。
- **上下文与知识：** 资料库、记忆混合召回、工具检索、多模态内容、上下文压缩与对话摘要进入统一运行时。
- **安全与外部动作：** 权限 Profile、审批、参数指纹、操作账本、回执、对账与敏感信息脱敏共同约束真实世界副作用。
- **证据与发布：** 每次终态运行生成独立证据，支持轨迹导出、发布审计、安装验收和崩溃恢复报告。
- **界面入口：** 主导航为聊天与资料库，执行轨迹在对话内联展示，交接入口位于资料库页头。

## 本地门禁

2026-12-02 与 2026-12-03 已完成以下本地检查，结果均为通过。具体用例数量会随代码变化，因此这里记录命令与结论，不把旧计数当成永久数字。

```bash
npm run version:check
npm run docs:constants:check
npm run lint:filesize
npm run knip
npm run typecheck
npm test
npm run test:web
npm run test:sandbox
npm run test:merge
npm run test:longrun
npm run build
npm run docs:build
```

另外完成：

- 18/18 离线长跑验收矩阵通过。
- 真实 `SIGKILL` 恢复演示通过，账本将已派发但未结算的操作标记为 `unknown`，重跑没有重复副作用。
- 0.9.0 安装包和便携包已构建，静默安装与文件版本核对通过。

## 真实评测结果

| 项目 | 当前结果 | 边界 |
| --- | --- | --- |
| 机制消融矩阵 | 120/120；86 passed、10 failed、24 needs_review | 单网关、单模型、10 题 × 3 次 |
| RQ1 操作账本 | 配对差 +0.9 pp，95% CI -1.7 到 +3.9 pp | 没有证明降低重复副作用 |
| RQ2 延迟工具目录 | 输入 token 增加、成本增加、通过率点估计下降 | 明确负结果 |
| RQ3 上下文压缩 | 正式矩阵 0 次，独立受控实验 28 vs 33 次 | 6 对输入与成本区间跨 0，strict pass 均 0 |
| 600–900 秒轨迹 | 2 条 `needs_review`，746,424 / 748,184 ms | 四阶段真实计算，objective 与 judge 100 |
| Native 多样本 | 3 passed / 4 failed / 2 needs_review | strict 3/9，单 provider |
| Desktop 多样本 | 2 passed / 7 failed / 1 needs_review | strict 2/10 |
| 已知根因诊断 | 原始 accuracy 4/5，evidence citation 25/25 | 5 个有效样本，1 个 unavailable |
| Hearth Terminal-Bench | official-flow 8/10；条件复跑 2/2 | 只能写 10/10 compatibility aggregate |
| Codex 参考 | 兼容子集 5/5；官方原样五题 0 valid reward | 五个新 trial 均受外部安装网络或 setup timeout 阻断 |
| 人工校准 | 评审包与 Judge 均 30/30；作者与独立评审 0/30 | κ 与 false pass/fail 不可计算 |
| Eval 级 unknown 恢复 | `EXP-20261202095736-e6a1da`：3/3 unknown、3/3 dispatched | 仅覆盖首轮 dispatch 后 SIGKILL |

## 明确留空项

- Terminal-Bench official `89×1` 与 `89×5` 已判定为本机不可行，需要更大的 Linux 主机和明确预算。
- 官方原样 Codex 五题已尝试，但 5 个 infrastructure error 使 token、成本与 pass rate 不可用。
- 没有至少 30 条作者与独立评审完成的人工校准。
- 没有自动更新签名、Authenticode 或企业策略安装验收。
- 没有干净 Windows 用户的完整升级、卸载与重装验收。
- 没有真实双设备同步、远程 Worker 部署和数周长期运行记录。

## 交付判断

`0.9.0` 的工程闭环和本地证据已经足以支撑预发布使用与复现。对外引用真实模型效果时必须同时写明模型、网关、样本量、失败分类和上述边界，不能把 compatibility aggregate、fixture、fake model 或阶段计划写成官方全量成绩。
