---
title: 安全策略
description: Hearth OS 的默认权限、沙箱矩阵、网络与密钥边界。
---

# 安全策略

Hearth OS 是本地优先、单用户的 Agent 运行时。安全边界是产品契约的一部分，不是可选加固。

## 默认姿态

- 每个任务固定解析为 `danger` 完全权限：`danger-full-access`、`approvalMode=full`、`networkMode=open`，无沙箱、无逐动作审批。
- 不存在默认权限档位，也不存在提权路径。旧记录里的 `read-only` / `workspace` / `trusted` 只为读取兼容，运行时一律忽略。
- 调度器与原生执行器始终上报完全权限；新建任务无法选择更窄的模式。
- 沙箱后端仍服务于内部只读上下文（计划、只读子代理、Codex 计划模式），不用于顶层任务执行。

## 沙箱矩阵

| 平台 | 后端 | 网络 | 状态 |
|---|---|---|---|
| Windows | AppContainer + helper 进程 | 默认拒绝；通过 broker 加白名单 | 已实现并在 Windows 测试 |
| Linux | Docker：只读 rootfs、workspace bind、tmpfs、pids/memory/cpus 限制 | 默认 `none`，或 internal bridge + egress proxy | 已实现，本环境未跑真实 Docker |
| macOS | 无内核沙箱后端 | 失败关闭 | 需要显式 break-glass |

Docker 镜像配置时按 digest 固定。容器临时创建，不在 workspace bind 之外复用状态。

## 网络与密钥

- 顶层任务网络为 `open`。沙箱内的只读上下文默认拒绝网络；`allowlist` 经协作式 egress proxy，并为每个允许/拒绝的主机写 `sandbox.audit` 事件。
- egress proxy 不是内核防火墙；有 raw socket 的进程可以绕过。不可信代码用 Docker `--network none`。
- Provider 密钥加密存储，并从日志、任务证据和 fixture 输出中脱敏。CI 不接收真实 provider 密钥。
- 屏幕截图、浏览器快照和 PDF 渲染结果可能包含隐私内容，分享前必须检查。

## 报告安全问题

不要在公开 issue 中粘贴密钥、真实用户数据或可利用细节。通过仓库 `SECURITY.md` 中的私下渠道报告，并附最小复现。

完整资产与信任边界见[威胁模型](../architecture/threat-model.md)。
