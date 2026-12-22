---
title: 安全策略
description: Hearth OS 的默认权限、网络与密钥边界。
---

# 安全策略

Hearth OS 是本地优先、单用户的 Agent 运行时。安全边界是产品契约的一部分，不是可选加固。

## 默认姿态

- 新任务默认解析为 `workspace`：`approvalMode=workspace`、`fullAccess=false`，文件限制在任务 roots，没有网络主机时 `networkMode=deny`。
- 四档为 `read-only`、`workspace`、`trusted`、`danger`。只有 `trusted` / `danger` 可整盘读写，网络分别按 allowlist / open。
- `approvalMode=full` 只取消常规询问，不会提升权限。`read-only` / `workspace` 即使收到 `fullAccess=true` 也保持非整盘权限。
- 显式历史权限快照保留；缺少档位的旧任务采用工作区默认，只有同时带旧 `fullAccess=true` 与 `approvalMode=full` 的快照兼容为 `danger`。

## 仍然生效的约束

- `command-policy.ts` 在 spawn 前拒绝破坏性 shell 模式。
- `action-policy.ts` 与证据策略引擎仍可拒绝具体动作；拒绝即终态，不会转为审批提示。
- `authorizeNativeTool` / `authorizeDshTool` 保留策略决策点与显式 deny 规则。交互式审批队列只服务后台工具任务与外部副作用。
- 网络上限由任务档位与 allowlist 决定。Provider 密钥加密存储，并从日志、任务证据和 fixture 输出中脱敏。CI 不接收真实 provider 密钥。
- 屏幕截图、浏览器快照和 PDF 渲染结果可能包含隐私内容，分享前必须检查。

## 已知限制

- Hearth 宿主没有通用内核级沙箱。档位约束经过 Hearth 工具层的文件与网络调用，不能约束主动绕过工具层的同用户进程。只应在你愿意暴露给 Agent 的机器和仓库上运行 Hearth。
- 命令策略与动作策略是 Hearth 工具层内的协作式检查，无法约束刻意绕过工具层的进程。
- Codex 映射为 `read-only` / `workspace-write` / `danger-full-access`，联网另受任务网络模式控制；直调 SDK 默认 `workspace-write` 且关闭网络。DeepSeek Harness 使用相同权限模式，planning 强制只读，当前 SDK 没有独立网络开关。

## 报告安全问题

不要在公开 issue 中粘贴密钥、真实用户数据或可利用细节。通过仓库 `SECURITY.md` 中的私下渠道报告，并附最小复现。

完整资产与信任边界见[威胁模型](../architecture/threat-model.md)。
