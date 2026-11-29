# Hearth OS 能力证据矩阵

更新：2026-11-29。标签定义：`implemented` 有完整实现与单元/集成测试；`fixture_verified` 用确定性 fixture / fake model 端到端验证；`real_run_pending` 具备执行能力但本次未跑真实数据；`not_implemented` 当前不支持。

## Wave 0 — 基线与门禁

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| Biome lint / format | implemented | `biome.json`、`package.json` | `npm run lint`、CI `ci.yml` | 保留既有 warning，不阻断 |
| Knip 基线报告 | implemented | `knip.json`、`npm run knip` | `docs/evaluation/knip-baseline-2026-11-29.md` | 仅报告基线，Wave 8 才清零 |
| 覆盖率阈值与 Web 测试 | implemented | `vitest.config.ts`、`vitest.web.config.ts` | `npm run coverage`、`npm run test:web` | 阈值按当前基线设定 |
| ADR 0001–0010 | implemented | `docs/adr/` | `npm run docs:build` | — |
| 运行时常量生成 | implemented | `scripts/docs-constants.mjs` | `npm run docs:constants:check` | — |

## Wave 1 — 默认安全与跨平台沙箱

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 权限 Profile 默认 workspace | implemented | `packages/core/src/permissions.ts`、`apps/server/src/service.ts` | `packages/core/src/permissions.test.ts`、`apps/server/src/app.test.ts` | 旧字段 `fullAccess` 仅由显式 danger 产生 |
| Scheduler 不隐式提权 | implemented | `apps/server/src/scheduler.ts`、`native-executor.ts` | `apps/server/src/scheduler.test.ts`、`native-executor.test.ts` | — |
| 审批提权与审计 | implemented | `apps/server/src/app.ts`、`apps/server/src/approval-ticket.ts` | `approval-ticket.test.ts`、`app.test.ts`、`SecurityPanel.render.test.tsx` | — |
| Docker 沙箱 | implemented | `apps/server/src/sandbox/docker-sandbox.ts` | `docker-sandbox.test.ts`（fake runner） | 本机无 Docker，真实容器未跑 |
| Egress proxy allowlist | implemented | `apps/server/src/sandbox/egress-proxy.ts` | `egress-proxy.test.ts` | 协作式代理，不是内核级防火墙 |
| 平台矩阵 fail-closed | implemented | `apps/server/src/native-executor.ts` | `sandbox/conformance.test.ts` | macOS 无后端时显式要求 break-glass |
| 安全面板 | implemented | `apps/web/src/components/SecurityPanel.tsx`、`SecuritySettingsPanel.tsx` | `SecurityPanel.render.test.tsx` | — |
| 威胁模型与 conformance | implemented | `docs/design/sandbox.md`、`docs/security/threat-model.md`、`SECURITY.md` | `docs/evaluation/sandbox-conformance.md` | Linux Docker 需 CI 环境复验 |

## Wave 2 — 多模态

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 消息与工具结果 ContentPart | implemented | `packages/agent-runtime/src/types.ts`、`image-parts.ts` | `journal.test.ts`、`compaction.test.ts`、`model-agent.parts.test.ts` | 旧 string 消息兼容 |
| 内容寻址 blob | implemented | `apps/server/src/blob-store.ts` | `blob-store.test.ts` | 单机 SQLite + 文件 |
| 四协议图片请求 | implemented | `apps/server/src/model-client.ts`、`model-agent.ts` | `model-client-protocols.test.ts`、`model-agent.test.ts` | 无真实模型调用 |
| 桌面/浏览器/PDF 图片 | implemented | `packages/agent-runtime/src/tools.ts`、`apps/server/src/browser-tools.ts` | `tools.test.ts`、`browser-snapshot.test.ts`、`pdf-render.test.ts` | 桌面截图仅 Windows |
| Chat 图片附件 → blob | implemented | `apps/server/src/chat-routes.ts`、`apps/web/src/pages/ChatPage.tsx` | `chat-routes.test.ts`、`ChatPage` 组件测试 | 5 个附件上限 |
| 图片 token 预算 | implemented | `packages/agent-runtime/src/compaction.ts`、`context-budget` | `compaction.test.ts`、`runtime.compact-trigger.test.ts` | 近似估算 |
| 端到端集成 | fixture_verified | `apps/server/src/multimodal-e2e.test.ts` | 上传 → blob → 两轮 fake model → 工具图片 → journal 重放 | 未接真实 provider 与真实桌面 |

## Wave 3 — 评测可信度

见 `hearth-eval` 的 `docs/evidence/capability-matrix.md`。OS 侧仅提供 runtime manifest/evidence contract 与 Hearth adapter 的被调用接口。

## Wave 4 — Benchmark 闭环

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| Benchmark profile / 容器描述 | implemented | `packages/agent-runtime/src/harness/profiles.ts`、`environment.ts` | `profiles.test.ts` | 真实镜像未拉取 |
| run-agent 稳定 JSON | implemented | `scripts/bench/run-agent.ts` | `run-agent` fixture、`hearth-os-adapter` 契约测试 | Docker 不可用时报错 |
| 并行 suite / resume / patch | implemented | `scripts/bench/run-suite.ts` | fixture suite 测试 | 单机 worker pool |
| Harbor installed agent | implemented | `integrations/harbor/` | `python -m unittest integrations.harbor.test_hearth_agent` | 未对真实 Harbor 跑 |
| SWE-bench adapter | implemented | `scripts/bench/swebench.ts` | `apps/server/src/swebench.test.ts` | 未下载真实数据集 |
| BenchmarkReport | implemented | `scripts/bench/report.ts` | `bench-report.test.ts` | — |
| synthetic fixture | fixture_verified | `scripts/bench/fixture.ts`、`bench/fixtures/terminal-mini` | `npm run bench:fixture` | 3 题合成数据 |
| 不执行 runbook | implemented | `docs/benchmark/runbook.md` | docs build | 真实跑分未执行 |

## Wave 5 — 多 Agent 写闭环

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| Merge pipeline | not_implemented | — | — | Wave 5 实施 |
| Writer 成员 | not_implemented | `apps/server/src/agent-mode.ts` | Team v1 仅只读成员 | Wave 5 实施 |
| 预算感知委派 | not_implemented | — | — | Wave 5 实施 |
| Merge UI | not_implemented | — | — | Wave 5 实施 |
| 三场景验收 | not_implemented | — | — | Wave 5 实施 |
| Eval merge cases | not_implemented | — | — | Wave 5 实施 |

## Wave 6 — 观测、Worker、配额

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| OpenTelemetry span | not_implemented | — | — | Wave 6 实施 |
| Prometheus histograms | not_implemented | — | — | Wave 6 实施 |
| 结构化日志 | not_implemented | — | — | Wave 6 实施 |
| Trace query API | not_implemented | — | — | Wave 6 实施 |
| Observability UI | not_implemented | — | — | Wave 6 实施 |
| Worker registry / lease / dispatch | not_implemented | — | — | Wave 6 实施 |
| Tenant token / quota | not_implemented | — | — | Wave 6 实施 |
| 100 并发 soak | not_implemented | — | — | Wave 6 实施 |
| Ops 文档 | not_implemented | — | — | Wave 6 实施 |
