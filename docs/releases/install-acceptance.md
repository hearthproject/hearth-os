---
title: '0.9.0 安装验收'
---

# 0.9.0 安装验收

日期：2026-11-30

## 产物

- 安装包：`release/Hearth_0.9.0_x64-setup.exe`
- 大小：38,499,890 bytes
- SHA256：`C9C95C14AECF2CDD1BF55B38534CF016D7541910BABAAAC0B23F44822B852DF8`
- Authenticode：`NotSigned`（本地构建，未配置签名证书）

## 安装

- 命令：`Hearth_0.9.0_x64-setup.exe /S`
- 结果：exit code 0；安装到 `%LOCALAPPDATA%\Programs\Hearth`
- 版本核对：`hearth_desktop.exe` 的 `FileVersion=0.9.0`、`ProductVersion=0.9.0`
- 资源核对：`resources\server` 与 `resources\sandbox` 已随包落盘

## 未验收

- 干净机（无 Node/Rust/WebView 缓存）安装。
- Authenticode 签名与自动更新。
- 安装后首次启动的完整 UI 冒烟（本次只核对文件版本与资源）。

## 构建修复

`scripts/build-server.mjs` 原先无法处理 `@napi-rs/canvas` 的 `.node` 预编译文件，导致 `release:build` 在 bundle 阶段失败。现已将 `.node` 配置为 `file` loader，安装包构建与静默安装均通过。
