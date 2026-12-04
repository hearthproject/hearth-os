---
title: 安装与环境准备
description: 安装 Hearth OS 所需的 Node.js、依赖、模型配置、桌面端和 runtime 包。
---

# 安装与环境准备

Hearth OS 是单用户、自托管的本地服务。安装完成后，服务端默认监听 `4317`，Web 控制台默认监听 `5173`。

## 环境要求

- Node.js 22.13 或更高版本。服务端使用 Node.js 内置的 `node:sqlite`，低版本无法启动。
- npm 10 或更高版本。
- Windows 桌面隔离能力需要本机 `hearth-native.exe`；Docker 沙箱需要可用的 Docker 引擎。
- 本地模型或云端模型二选一。模型密钥保存在 `.hearth/master.key` 加密的本机数据库中。

## 安装依赖

```bash
git clone https://github.com/hearthproject/hearth-os.git
cd hearth-os
npm ci
```

`npm ci` 会安装根工作区、服务端、Web、桌面端和 `packages/agent-runtime` 的依赖。

## 配置模型

启动服务后打开 <http://127.0.0.1:5173>，进入 **设置 → 模型** 创建模型档案，再到 **设置 → 执行器** 绑定执行器。至少要有一个可用的聊天模型，首次真实验证和日常任务才能运行。

不调用模型的离线自检可以先跑：

```bash
npm run first:run -- --fake
```

## 桌面端

```bash
npm run tauri:build
```

构建产物在 `release/`。桌面端资源目录和打包约束见[桌面资源说明](../development/packages.md)。

## 作为依赖安装 runtime

`@hearth/agent-runtime` 可以打包后在另一个项目安装：

```bash
cd packages/agent-runtime
npm pack
```

生成的 tarball 可用于外部 harness 或自己的服务。包内 API 与运行约束见[包与运行时](../development/packages.md)。

## 下一步

- [启动与第一个任务](./quick-start.md)
- [首次运行验证](./first-run.md)
