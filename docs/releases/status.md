---
title: '当前交付状态'
description: "2026-12-22 的运行时能力、自动门禁、跨仓边界与明确留空项。"
outline: [2, 3]
---

# 当前交付状态

核对日期：2026-12-22。当前源码版本为 `0.9.1`，尚未发布；GitHub 最新 Release 仍是 `v0.9.0`。本文只记录当前 `main` 可复现的事实，不把页面存在或计划描述当成交付结果。

## 这一版已经具备什么

- **任务与恢复：** 任务、运行、轮次、工具调用、审批、检查点与操作账本进入同一条持久链路；未结算操作在下一进程拒绝自动重放。
- **多执行器：** Native、Codex、DeepSeek Harness 共用任务与证据协议；团队模式按执行器能力启用或显式降级。
- **执行模型：** 新任务默认使用 `workspace` 权限；只读 / 工作区 / 受信任 / 完全四档随任务冻结，审批模式只决定何时询问。任务可读写范围与默认联网策略由档位决定，命令/动作策略、后台外部审批与进程树清理仍在链路中。
- **上下文与知识：** 资料库、记忆混合召回、工具检索、多模态内容、上下文压缩与对话摘要进入统一运行时。
- **安全与外部动作：** 权限 Profile、审批、参数指纹、操作账本、回执、对账与敏感信息脱敏共同约束真实世界副作用。Codex 与 DeepSeek Harness 继承任务的四档映射，planning 始终只读。
- **证据与发布：** 每次终态运行生成独立证据，支持轨迹导出、发布审计、安装验收和崩溃恢复报告。
- **界面入口：** 主导航为聊天与资料库，执行轨迹在对话内联展示，交接入口位于资料库页头。

## 本地门禁

2026-12-02 至 2026-12-04 已完成以下本地检查，结果均为通过。具体用例数量会随代码变化，因此这里记录命令与结论，不把旧计数当成永久数字。

```bash
npm run version:check
npm run docs:constants:check
npm run docs:facts:check
npm run lint:filesize
npm run knip
npm run typecheck
npm test
npm run test:web
npm run test:merge
npm run test:longrun
npm run typecheck:scenarios
npm run scenario:report
npm run build
npm run docs:build
```

另外完成：

- 18/18 离线长跑验收矩阵通过。
- 24 个白盒场景（P0 14、P1 10，默认 72 次运行）与 `scenarios/manifest.json` 一致。
- 真实 `SIGKILL` 恢复演示通过，账本将已派发但未结算的操作标记为 `unknown`，重跑没有重复副作用。
- 0.9.0 安装包和便携包已构建，静默安装与文件版本核对通过。

## 跨仓评测

评测题库、评分器、实验矩阵、公开 benchmark 与人工复核属于 `hearth-eval`。本页不复制这些数字，避免 OS 发布状态和评测结果出现两个过期版本。

- 当前真实结果：[hearth-eval 评测结果](https://hearthproject.github.io/hearth-eval/results/)
- 运行时的白盒场景、崩溃恢复与桥接证据：[Hearth OS 能力证据矩阵](../evidence/capability-matrix.md)
- 运行时技术报告：[可恢复 Agent 运行时技术报告](../evidence/technical-report.md)

OS 侧只保留可复现的运行时证据；任何评测数字在被引用前，都要回到 eval 站的实验 ID、样本量与未完成项核对。

## 明确留空项

- Terminal-Bench official `89×1` 与 `89×5` 已判定为本机不可行，需要更大的 Linux 主机和明确预算。
- 官方原样 Codex 五题已尝试，但 5 个 infrastructure error 使 token、成本与 pass rate 不可用。
- 没有至少 30 条作者与独立评审完成的人工校准。
- 没有自动更新签名、Authenticode 或企业策略安装验收。
- 没有干净 Windows 用户的完整升级、卸载与重装验收。
- 没有真实双设备同步、远程 Worker 部署和数周长期运行记录。

## 交付判断

当前 `0.9.1` 源码的工程闭环和本地证据已经足以继续复现与验收，但它尚未形成新的 GitHub Release。对外引用真实模型效果时必须同时写明模型、网关、样本量、失败分类和上述边界，不能把 compatibility aggregate、fixture、fake model 或阶段计划写成官方全量成绩。



