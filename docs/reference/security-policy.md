---
title: 安全策略
description: Hearth OS 的默认权限、网络与密钥边界。
---

# 安全策略

Hearth OS 是本地优先、单用户的 Agent 运行时。安全边界是产品契约的一部分，不是可选加固。

## 默认姿态

- 每个任务固定解析为 `danger` 完全权限：`approvalMode=full`、`networkMode=open`，无 OS 级沙箱、无逐动作审批。
- 不存在默认权限档位，也不存在提权路径。旧记录里的 `read-only` / `workspace` / `trusted` 只为读取兼容，运行时一律忽略。
- 调度器与原生执行器始终上报完全权限；新建任务无法选择更窄的模式。

## 仍然生效的约束

- `command-policy.ts` 在 spawn 前拒绝破坏性 shell 模式。
- `action-policy.ts` 与证据策略引擎仍可拒绝具体动作；拒绝即终态，不会转为审批提示。
- `authorizeNativeTool` / `authorizeDshTool` 保留策略决策点与显式 deny 规则。交互式审批队列只服务后台工具任务与外部副作用。
- 顶层任务网络为 `open`。Provider 密钥加密存储，并从日志、任务证据和 fixture 输出中脱敏。CI 不接收真实 provider 密钥。
- 屏幕截图、浏览器快照和 PDF 渲染结果可能包含隐私内容，分享前必须检查。

## 已知限制

- 任何平台都没有内核级沙箱。任务进程可以读写、联网到当前用户能触达的任何位置。只应在你愿意暴露给 Agent 的机器和仓库上运行 Hearth。
- 命令策略与动作策略是 Hearth 工具层内的协作式检查，无法约束刻意绕过工具层的进程。
- Codex 与 DeepSeek Harness 保留各自执行器的沙箱参数；Hearth 透传解析后的模式，但不负责强制执行。

## 报告安全问题

不要在公开 issue 中粘贴密钥、真实用户数据或可利用细节。通过仓库 `SECURITY.md` 中的私下渠道报告，并附最小复现。

完整资产与信任边界见[威胁模型](../architecture/threat-model.md)。
