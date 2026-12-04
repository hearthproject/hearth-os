---
title: 'Cassette 重放与分叉识别'
---

# Cassette 重放与分叉识别

更新：2026-11-30。证据等级：`implemented`；重放验证使用合成 exchange，未录真实 provider 流量。

## 目标

重放不是“把日志读一遍”，而是让真实 runtime 在确定性模型/工具平面上再跑一次，用于：

- 复现一次失败，而不重新烧 token；
- 验证一次修复不会改变既有轨迹；
- 在没有 provider 的机器上跑回归。

## Cassette 结构

`packages/agent-runtime/src/harness/cassette.ts`：

- `schemaVersion = 1`，拒绝静默升级；
- exchange 类型：`model.request/response`、`tool.call/result`、`approval.decision`、`context.candidates/selected`、`environment.snapshot`、`checkpoint`、`termination`；
- 每条 exchange 有 `id`、`parentId`、`sequence`、`requestFingerprint`、`environmentDigest`、输入/输出 blob 描述符、usage、副作用回执；
- 内容寻址：`ContentDescriptor` 只存 `sha256` 与短摘要，敏感 payload 不落明文；
- `simulated: true` 标明替代响应，不能伪装成真实调用。

## 三种模式

| 模式 | 行为 | 用途 |
| --- | --- | --- |
| `record` | 调真实模型/工具，写 exchange | 录制回归样本 |
| `strict_replay` | 只读 cassette；缺 exchange 立即失败 | CI 确定性回归 |
| `live_on_divergence` | 匹配失败时回退真实调用，并记录 divergence | 探索性对比 |

## 指纹与匹配

- `requestFingerprint`：模型请求（messages + tools schema + 采样参数）的 sha256；
- `environmentDigest`：工作区文件树、依赖锁与平台/权限模式的摘要；
- 匹配顺序：精确 fingerprint → 同 step 的近似（仅 `live_on_divergence`）→ 未命中；
- 未命中在 `strict_replay` 产生 `CASSETTE_MISS`，附带最近候选与差异字段，不静默改走真实调用。

## Divergence 分类

- **请求差异**：prompt/tools 变了，通常意味着修复改变了模型输入；
- **环境差异**：文件树或依赖变了，重放结果不可比；
- **输出差异**：模型相同输入但输出不同，说明录制不是确定性的；
- **副作用差异**：工具回执与录制不一致，优先阻断。

`packages/agent-runtime/src/harness/cassette.test.ts` 覆盖录制/严格重放/指纹不匹配/副作用回执四类。

## 已知限制

- 没有真实 provider 的 cassette 样本；当前用例是合成 exchange；
- 流式 delta 只保留最终消息，不逐 token 重放；
- 图片/大文件以 blob 引用，跨机器重放需要同步 blob 存储；
- `live_on_divergence` 可能产生新的真实调用，CI 默认禁用。
