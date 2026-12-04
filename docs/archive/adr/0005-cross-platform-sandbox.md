---
title: '架构决策 0005：跨平台沙箱与失败关闭'
status: archived
---

# 架构决策 0005：跨平台沙箱与失败关闭

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

## 背景

Windows 有真实 AppContainer 沙箱，但 Linux / macOS 没有等价实现；之前 `danger-full-access` 在非 Windows 路径上会成为事实默认。README 宣称的 `networkHosts` 白名单也没有实现。

## 决策

1. 平台矩阵：
   - Windows：AppContainer + 文件/网络/环境限制。
   - Linux：Docker provider，ro rootfs、workspace rw、tmpfs、pids/memory/cpus、network none 或 internal bridge + egress proxy。
   - macOS：没有内核级实现时 fail-closed，必须显式 `HEARTH_NATIVE_SANDBOX=off` + `HEARTH_ALLOW_UNSANDBOXED=1` 才能降级。
2. 网络白名单用 egress proxy 实现 CONNECT allowlist；这是应用层代理，不宣称内核级。
3. 不支持的能力返回 `SANDBOX_UNAVAILABLE`，不得静默 open。
4. 每次决策写 `sandbox.audit`，Evidence 页可见。

## 影响

- Linux 需要 Docker 才能完整执行；没有 Docker 时任务失败而不是裸跑。
- egress proxy 只覆盖遵守代理的工具；直接 socket 仍可能绕过，必须在文档和面试里承认。
- 沙箱测试需要 fake runner + 可选真实 Docker 集成，CI 夜间跑。

## 退出条件

当 macOS seatbelt 或 Linux landlock/seccomp 实现达到同等覆盖时，新增 provider 并更新矩阵；在此之前不删除 fail-closed。


