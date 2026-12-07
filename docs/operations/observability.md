# 可观测性、Worker 与配额

更新：2026-12-04。实现位置：`apps/server/src/observability/`、`apps/server/src/workers/`、`apps/server/src/tenants/`。界面入口：设置 → 诊断（`/settings?tab=diagnostics`，`DiagnosticsPanel`）。

## Span 层级

`ObservabilityService` 使用 OpenTelemetry `TracerProvider` + `InMemorySpanExporter` + `SimpleSpanProcessor`。没有 collector 时 span 只留在内存，进程重启清空；默认不依赖网络。

`buildServer` 包装 native runner：

```text
task
└── run
    └── turn
        ├── model
        └── tool
```

- `task` 属性：`hearth.task_id`
- `run`：`hearth.run_id`
- `turn`：`hearth.turn`
- `model`：耗时、工具调用数
- `tool`：工具名、耗时、错误状态

`ObservabilityService.withSpan` / `startSpan` / `endSpan` 也可被其他执行器复用；测试覆盖四层嵌套、traceId 注入、错误 span 和按名称过滤。

限制：真实 collector/OTLP 导出未接入；runtime 只在 native 执行器包装层记录 model/tool 事件，Codex 与 DSH 不产生同样的 span。

## Prometheus 指标

`MetricsRegistry` 提供直方图：

| 指标 | 桶 |
| --- | --- |
| `hearth_model_duration_ms` | 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000 |
| `hearth_tool_duration_ms` | 10, 50, 100, 250, 500, 1000, 2500, 5000, 15000 |
| `hearth_tool_duration_ms` | 10, 50, 100, 250, 500, 1000, 2500, 5000, 15000 |
| `hearth_queue_duration_ms` | 10, 50, 100, 500, 1000, 5000, 30000, 120000 |
| `hearth_model_tokens` | 100 … 500000 |
| `hearth_run_cost_usd` | 0.001 … 20 |

计数器：`hearth_scheduler_failures_total`。`GET /api/metrics/prometheus` 把上下文指标与这些指标拼成一份文本；`GET /api/observability/summary` 返回 p50/p95、token、成本、worker 队列和租户配额快照。

HTTP 请求也会在统一响应钩子中记录：`hearth_http_requests_total`、`hearth_http_4xx_total`、`hearth_http_5xx_total` 和 `hearth_http_request_duration_ms`。这些指标带有 `method`、`route`、`status_class` 标签。`/api/metrics/prometheus` 自身不计入请求统计，避免监控轮询放大请求量。

限制：cost 目前只有注册表和测试，没有从所有执行路径自动记账；`queue_duration` 在 native 包装层记录为 0，真实排队时间需要 scheduler 接入。

## 结构化日志

`StructuredLogger` 每条一行 JSON：`time`、`level`、`event`、`traceId`、`fields`。字段名英文；`authorization`、`api_key`、`token`、`password`、`secret`、`cookie`、`credential` 按 key 脱敏，`Bearer …`、`sk-…`、`ghp_…` 按值脱敏。`logger.info("team.merge")` 与 `worker.registered` 已接入。

限制：服务端仍有历史 `console` 调用；新模块使用 logger，完整替换是后续清理项。

## Worker 注册表

`WorkerRegistry` 提供注册、心跳、容量、lease、fencing token、过期回收、失败重试与死信队列。默认单进程内存实现；`drainWorker` 是可注入 handler 的 in-process worker。HTTP 路由：

- `GET /api/workers` — workers/jobs/stats/dead letters
- `POST /api/workers` — 注册
- `POST /api/workers/:id/heartbeat`
- `POST /api/workers/jobs` — 入队
- `POST /api/workers/leases` — 取租约
- `POST /api/workers/leases/:jobId/complete` — 完成或带 `error` 失败

测试覆盖 100 个 job 的并发 drain、过期租约后 fencing token 拒绝旧完成、重复失败进入死信。

限制：没有远程 HTTP worker 客户端；registry 不持久化，重启丢 job/lease；没有任务结果上传协议。

## 租户 token 与配额

`TenantRegistry` 默认创建 `local` 租户：

- 无 token 的本地请求直接映射到 `local`，保留单用户开发体验；
- 显式 token 使用 SHA-256 存储，明文只在签发时返回一次；
- scope：`observability:read`、`workers:write`、`runs:write`、`admin`；
- 配额：并发、每日 token、每日 USD；超限抛 `429`（`QUOTA_CONCURRENCY` / `QUOTA_TOKENS` / `QUOTA_USD`）；
- 所有 token 与配额决定写审计数组。

限制：配额目前在 worker HTTP 路由和库层验证；scheduler 的真实 run 还没有按租户归属记账。`maxUsd` 需要价格函数，默认只有库层测试。


