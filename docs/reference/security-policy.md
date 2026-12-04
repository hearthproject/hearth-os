---
title: 安全策略
description: Hearth OS 的默认权限、沙箱矩阵、网络与密钥边界。
---

# 安全策略

Hearth OS 是本地优先、单用户的 Agent 运行时。安全边界是产品契约的一部分，不是可选加固。

## 默认姿态

- 新任务解析为 `workspace` 权限配置：`workspace-write`、外部动作需审批、网络默认拒绝。
- `trusted` 与 `danger` 是用户的显式选择。`danger` 需要审批票据并发出 `task.permissions.elevated`，审计记录在安全面板可见。
- 调度器不注入 `fullAccess`；执行权限从已存储的任务配置推导。
- 缺少沙箱后端时失败关闭。`HEARTH_NATIVE_SANDBOX=off` 只能与 `HEARTH_ALLOW_UNSANDBOXED=1` 同时使用，界面记录 break-glass 警告。

## 沙箱矩阵

| 平台 | 后端 | 网络 | 状态 |
|---|---|---|---|
| Windows | AppContainer + helper 进程 | 默认拒绝；通过 broker 加白名单 | 已实现并在 Windows 测试 |
| Linux | Docker：只读 rootfs、workspace bind、tmpfs、pids/memory/cpus 限制 | 默认 `none`，或 internal bridge + egress proxy | 已实现，本环境未跑真实 Docker |
| macOS | 无内核沙箱后端 | 失败关闭 | 需要显式 break-glass |

Docker 镜像配置时按 digest 固定。容器临时创建，不在 workspace bind 之外复用状态。

## 网络与密钥

- 网络默认拒绝。`allowlist` 经协作式 egress proxy，并为每个允许/拒绝的主机写 `sandbox.audit` 事件。
- egress proxy 不是内核防火墙；有 raw socket 的进程可以绕过。不可信代码用 Docker `--network none`。
- Provider 密钥加密存储，并从日志、任务证据和 fixture 输出中脱敏。CI 不接收真实 provider 密钥。
- 屏幕截图、浏览器快照和 PDF 渲染结果可能包含隐私内容，分享前必须检查。

## 报告安全问题

不要在公开 issue 中粘贴密钥、真实用户数据或可利用细节。通过仓库 `SECURITY.md` 中的私下渠道报告，并附最小复现。

完整资产与信任边界见[威胁模型](../architecture/threat-model.md)。
