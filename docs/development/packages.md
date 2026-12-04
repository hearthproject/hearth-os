---
title: '包与运行时'
description: 工作区包、可安装 runtime、桌面资源与 terminal-mini 的边界。
---

# 包与运行时

Hearth OS 是 npm workspace。服务端、Web、桌面端和可复用运行时分开打包，避免把产品壳与 Agent 内核绑死。

## 工作区

| 路径 | 作用 |
|---|---|
| `packages/agent-runtime` | 通用 Agent 内核、工具循环、编码 harness、T1/T2 操作合同 |
| `packages/core` | 领域类型、执行模式、状态机与共享 DTO |
| `packages/eventlog` | SQLite 单一事件日志、迁移与投影 |
| `packages/codex-executor` | Codex 适配器 |
| `packages/deepseek-executor` | DeepSeek Harness 适配器 |
| `apps/server` | Fastify 控制面：调度、审批、效果、上下文、记忆、渠道与运维 |
| `apps/web` | 聊天、资料库、设置与连接 |
| `apps/native` | Windows 沙箱、PTY 与租约 helper |
| `apps/desktop-tauri` | Tauri 2 桌面壳、托盘与内置 Node |

## 打包 runtime

```bash
cd packages/agent-runtime
npm pack
```

生成的 tarball 可以在其他项目安装。运行时只依赖公开类型和注入的服务接口，不读取 Hearth OS 的 `.hearth` 目录。

## 桌面资源

`apps/desktop-tauri` 打包时需要带上：

- `hearth-native.exe` 与必要的原生 DLL；
- 内置 Node 可执行文件和 `apps/server` 构建产物；
- Web 静态资源；
- 默认技能与品牌资源。

资源和签名规则见 `apps/desktop-tauri/README.md` 与[发布流程](./releasing.md)。

## terminal-mini

`bench/terminal-mini` 是 Terminal-Bench 风格的最小合成适配器，用于验证执行链路与报告契约。它不包含真实数据集，也不产生模型分数。运行方式见[基准工具与 Harbor](./benchmarks.md)。
