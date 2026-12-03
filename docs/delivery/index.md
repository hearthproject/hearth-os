---
title: "版本范围与交付路线"
description: "Hearth 0.9.0 预发布版本的范围、已经完成的工程闭环、真实评测结果和剩余验收项。"
outline: [2, 3]
---

# 版本范围与交付路线

<p class="lead">本页只保留对当前版本仍然有效的范围与结论。逐日开发记录、已经完成的阶段任务和一次性验收快照不再单独维护，避免历史计划与当前实现混在一起。</p>

## 当前版本

截至 2026-12-02，`main` 是 `0.9.0` 预发布版本。产品形态是单用户、本地优先、聊天优先的个人 Agent 控制面。服务端使用 SQLite 事件日志，`HostKernel` 管理宿主租约与阶段化恢复，证据独立写入 `evidence.sqlite`。工作流包含模型配置、执行器选择、权限 Profile、审批、操作账本、检查点、产物、恢复与运行证据。

## 已形成闭环的能力

| 领域 | 当前状态 |
| --- | --- |
| 任务与恢复 | 持久任务、计划与目标模式、检查点、回放、未结算操作拒绝自动重放 |
| 执行与隔离 | Native、Codex、DeepSeek Harness；Windows AppContainer、Docker 沙箱、ConPTY 与后台进程 |
| 安全与审批 | 权限配置、风险分级、审批票据、外部动作回执与敏感信息脱敏 |
| 上下文与知识 | 资料库、记忆混合召回、工具检索、上下文压缩、多模态消息与工具输出 |
| 评测与证据 | 71 道评测题、18 道长程题、120 次正式消融矩阵、两条 600–900 秒轨迹、受控压缩、Harbor 接入 |
| 发布 | 0.9.0 安装包、便携包、发布审计与安装验收记录 |

## 当前可引用的结果

- 当前代码完成 **120/120** 次真实消融运行，其中 86 passed、10 failed、24 needs_review。
- RQ1 没有证明操作账本能降低重复副作用，RQ2 的延迟工具目录是明确负结果，RQ3 的压缩机制在本矩阵中未真实触发。
- Hearth 的 Terminal-Bench official-flow 试跑为 **8/10**，两个失败来自验证器依赖安装网络错误。条件兼容复跑为 2/2，可合并表述为 **10/10 compatibility aggregate**。
- Codex 参考兼容子集为 **5/5**，不是官方原样全量基线。
- 18/18 离线长跑验收矩阵通过，另有真实 `SIGKILL` 恢复演示。

## 仍未完成

- 作者与独立评审尚未完成 30 条人工盲评，因此 reviewer κ、judge-human κ、false pass 与 false fail 不能计算。
- 两条真实执行超过 600 秒的终态轨迹已完成，均为 `needs_review`、objective 与 judge 100。eval 级真实 `unknown` 恢复已完成 3/3。
- Terminal-Bench official `89×1` 与 `89×5` 已评估为本机不可行。官方原样 Codex 五题已尝试，但五个 trial 均受外部安装网络或 setup timeout 阻断。
- 自动更新签名、Authenticode、干净 Windows 用户的安装与卸载、真实双设备同步和数周长期运行仍未验收。

## 继续阅读

- [当前交付状态](/delivery/status)
- [能力证据矩阵](/evidence/capability-matrix)
- [评测与验证](/evaluation/)
- [可恢复 Agent 运行时技术报告](/reports/technical-report)
- [0.9.0 发布说明](/releases/0.9.0)
