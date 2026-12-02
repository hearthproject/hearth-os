# 可观测性设计

更新：2026-11-30。实现细节与运维口径见 `docs/ops/observability.md`；本页记录设计边界。

## 目标

一条任务从 API 到 scheduler、executor、model、tool、sandbox 的路径必须可追踪，且默认不依赖外部 collector。

## Span 模型

```text
task
└── run
    └── turn
        ├── model.call
        └── tool.call
             └── sandbox.exec（有沙箱时）
```

每个 span 带 `traceId`、`taskId`、`runId`、`turn`、`toolName`、`model`、`tokens`、`costUsd`、`status`。默认 `InMemorySpanExporter`；可选 OTLP，但 CI 不依赖 collector。

## 指标

- 直方图：`hearth_model_duration_ms`、`hearth_tool_duration_ms`、`hearth_sandbox_duration_ms`、`hearth_queue_duration_ms`、`hearth_model_tokens`、`hearth_run_cost_usd`。
- 计数器：`hearth_scheduler_failures_total`。
- 查询：`GET /api/observability/traces`、`GET /api/observability/summary`、`GET /api/metrics/prometheus`。

## 日志

结构化 JSON logger，字段英文；`authorization`、`api_key`、`token`、`password`、`secret`、`cookie`、`credential` 按 key 脱敏。新模块统一使用 logger；历史 console 调用是已记录的清理债务。

## 边界

- 内存 exporter 重启清空，不是持久化 tracing 后端。
- Codex / DSH 执行器不产生与 native 相同的 model/tool span。
- queue duration 目前只在 native 包装层记录，真实排队时间需要 scheduler 记账。
- 不做真实压测；100 并发 soak 使用 fake model/tools，见 `scripts/soak-100.ts` 与 `apps/server/src/soak.test.ts`。
