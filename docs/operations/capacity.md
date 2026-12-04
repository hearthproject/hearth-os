---
title: '容量模型与 SLO'
---

# 容量模型与 SLO

更新：2026-11-29。基准来自本机合成 soak，不代表真实模型延迟。

## 合成 soak

`npm run bench:soak` 默认 100 个 session、4 个 worker、每个 worker 并发 5，fake model + fake tools，无真实 provider 调用。2026-11-29 本机结果：

| 指标 | 值 |
| --- | --- |
| completed | 100 / 100 |
| dead letters | 0 |
| elapsed | 38 ms |
| throughput | 2631.6 session/s |
| queue p50 | 26 ms |
| queue p95 | 37 ms |
| heap used | 8.7 MB |
| model calls | 100（fake） |
| tool calls | 300（fake） |

这说明 registry/lease/drain 路径没有明显泄漏或死锁；它不说明真实 LLM、sandbox 或磁盘 IO 的容量。报告写入 `bench/reports/soak-100.json`（gitignored）。

## SLO（内部目标，不是对外承诺）

| 指标 | 目标 | 观测 |
| --- | --- | --- |
| native 任务成功率 | ≥ 95%（同版本、非 provider 故障） | `hearth_scheduler_failures_total`、run 状态 |
| model P95 | ≤ 30s | `hearth_model_duration_ms` |
| tool P95 | ≤ 15s | `hearth_tool_duration_ms` |
| 合并冲突回退 | 100% 不留下半合并 | `mergeWorktree` 测试与 receipt |
| worker 租约过期回收 | ≤ 2× lease duration | `WorkerRegistry.reapExpired` |
| 观测接口 | p95 < 200ms | 本地内存 exporter；未做压测 |

## 容量估算

- 单进程 worker registry 只保存元数据；100 个 job 的堆增量约 8.7 MB，按 job 数量线性增长。
- 每个 native run 的真实内存由模型上下文、工具输出和沙箱决定，不能用合成数字外推。
- 并发上限默认来自 `WorkerRegistry.capacity` 与租户 `maxConcurrency`；本地默认 2，生产需按宿主内存和 provider 速率调低。
- 合并是 Git 操作，成本与 diff 大小线性相关；当前未做超大仓库基准。

## 待补

- 真实 provider 与 sandbox 的 soak；
- 多进程/多机 worker 的 HTTP transport 压测；
- 按租户的 run 级记账（当前配额在 worker 路由与库层生效）；
- OTLP collector 导出与持久化 trace 存储。
