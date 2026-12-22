---
title: 'Hearth OS 能力证据矩阵'
---

# Hearth OS 能力证据矩阵

更新：2026-12-04。本页只记录 Hearth OS 运行时侧的能力与证据；题库、评分器、实验矩阵、人工复核和公开 benchmark 的当前结果在 hearth-eval 文档站维护，不在这里复制。标签定义：`implemented` 有完整实现与单元/集成测试；`fixture_verified` 用确定性 fixture / fake model 端到端验证；`real_run_pending` 具备执行能力但本次未跑真实数据；`not_implemented` 当前不支持。

## Wave 0 — 基线与门禁

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 全仓 TypeScript | implemented | `tsconfig.json`、`scripts/bench/swebench.ts` | `npm run typecheck`；SWE-bench 类型修复 `a0952ed3` | 无 |
| Biome lint / format | implemented | `biome.json`、`package.json` | `npm run lint`、CI `ci.yml` | 保留既有 warning，不阻断 |
| Knip 基线报告 | implemented | `knip.json`、`npm run knip` | `npm run knip`；2026-11-30 已清零 | 动态入口与构建脚本显式 ignore |
| 覆盖率阈值与 Web 测试 | implemented | `vitest.config.ts`、`vitest.web.config.ts` | `npm run coverage`、`npm run test:web` | 阈值按当前基线设定 |
| ADR 0001–0010 | implemented | `docs/archive/adr/` | `npm run docs:build` | 归档记录，不代表当前实现 |
| 运行时常量生成 | implemented | `scripts/docs-constants.mjs` | `npm run docs:constants:check` | — |
| main CI green | implemented after final push | `.github/workflows/ci.yml` | 本地门禁通过，最终提交推送后要求同一 SHA 连续三次 success | 具体 run 链接随最终交付记录核对 |

## Wave 1 — 权限与审批现状

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 权限档位生效 | implemented | `packages/core/src/permissions.ts`、`apps/server/src/service.ts`、`apps/server/src/native-executor.ts` | `packages/core/src/permissions.test.ts`、`apps/server/src/service.test.ts`、`native-executor.test.ts` | 只读 / 工作区 / 受信任 / 完全四档在创建任务时冻结；未指定时默认工作区，`approvalMode=full` 只取消常规询问，不提升文件或网络权限 |
| 外部执行器权限映射 | implemented | `apps/server/src/executor-adapter.ts`、`packages/codex-executor/src/executor.ts`、`packages/deepseek-executor/src/index.ts` | `executor-adapter.test.ts`、`codex-executor/src/executor.test.ts` | 四个权限档位分别映射到只读、工作区写、整盘三档执行器沙箱；Codex 联网还受任务网络模式和 allowlist 控制，planning 强制只读。DeepSeek Harness 当前 SDK 只暴露权限模式 |
| 历史权限快照 | implemented | `packages/eventlog/src/store/mappers-task.ts`、`packages/core/src/permissions.ts` | `database.test.ts`、`permissions.test.ts` | 带档位的旧任务原样重载；缺少档位但同时带旧 `fullAccess=true` 与 `approvalMode=full` 的快照按 danger 兼容，其余无快照任务采用工作区默认 |
| Scheduler 不写权限 | implemented | `apps/server/src/scheduler.ts`、`native-executor.ts` | `apps/server/src/scheduler.test.ts`、`native-executor.test.ts` | 无运行中权限变更入口 |
| 后台审批与审计 | implemented | `apps/server/src/app.ts`、`apps/server/src/approvals.ts` | `approval-ticket.test.ts`、`background-tools.test.ts` | 前台工具提示已移除 |
| 安全面板 | implemented | `apps/web/src/components/SecurityPanel.tsx`、`SecuritySettingsPanel.tsx` | `SecurityPanel.render.test.tsx` | — |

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

## Wave 3 — 运行时证据与跨仓契约

评测题、评分、实验编排和人工复核属于 hearth-eval；OS 只提供可复现的运行时证据、白盒场景和版本化桥接。

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 白盒场景 | implemented | `scenarios/manifest.json`、`scenarios/schema/scenario-report.v1.json` | 24 个白盒场景（P0 14、P1 10，默认 72 次运行）；`npm run typecheck:scenarios`、`npm run scenario:report` | 使用假用户、假偏好、假秘密与可控时钟，不读真实账户 |
| 场景报告 | implemented | `scenarios/schema/scenario-report.v1.json` | `scenario-report/1` JSON；默认 `.hearth/scenario-runs/<timestamp>/report.json`，逐 run 写 `evidence.json` | 报告只证明运行时内部不变量，不等同端到端能力 |
| Eval bridge | implemented | `apps/server/src/evidence/eval-api.ts` | `/api/eval/health`、`POST /api/eval/tasks`、`GET /api/eval/tasks/:taskId`、`POST /api/eval/tasks/:taskId/cancel`、`GET /api/eval/tasks/:taskId/trace`、`GET /api/eval/tasks/:taskId/artifacts`、`POST /api/eval/judge` | 需 eval 侧主动调用；OS 不自动探测同级仓库 |
| 桥接版本头 | implemented | `apps/server/src/evidence/eval-api.ts` | 所有响应带 `x-hearth-eval-bridge: 1.0.0`；health 返回端点清单 | 版本升级需两侧同步 |
| 契约比对 | implemented | `scripts/check-scenario-contract.mjs` | `npm run contract:check`；仅在 `HEARTH_EVAL_REPO` 存在时比对 eval schema | 未设置时跳过，不代替 CI 跨仓任务 |
| 运行时 manifest/evidence | implemented | `apps/server/src/evidence/` | 终态 run 输出 `run-evidence.json`；时间分段、token 与成本字段 | 逐 run 明细留在本机，不进入公开站 |

## Wave 4 — Benchmark 闭环

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| Benchmark profile / 容器描述 | implemented | `packages/agent-runtime/src/harness/profiles.ts`、`environment.ts` | `profiles.test.ts` | 真实镜像未拉取 |
| run-agent 稳定 JSON | implemented | `scripts/bench/run-agent.ts` | `run-agent` fixture、`hearth-os-adapter` 契约测试 | Docker 不可用时报错 |
| 并行 suite / resume / patch | implemented | `scripts/bench/run-suite.ts` | fixture suite 测试 | 单机 worker pool |
| Harbor installed agent | fixture_verified + real pilot | `integrations/harbor/` | 6/6 adapter tests；Hearth official-flow 10 题为 8/10、0 exceptions；条件复跑 2/2 | 10/10 只是 compatibility aggregate；两个 official 失败为 verifier 网络错误 |
| Eval 级 unknown 恢复 | implemented + real run | `scripts/bench/run-agent.ts` `--crash-after-dispatch`；`hearth-eval` Hearth OS adapter | `EXP-20261202095736-e6a1da`：3/3 task/run `unknown`，3/3 `dispatched` 账本证据，3/3 score null | 仅重组任务在首轮 dispatch 后 `SIGKILL`，不代表所有外部副作用可判定 |
| SWE-bench adapter | implemented | `scripts/bench/swebench.ts` | `apps/server/src/swebench.test.ts` | 未下载真实数据集 |
| BenchmarkReport | implemented | `scripts/bench/report.ts` | `bench-report.test.ts` | — |
| synthetic fixture | fixture_verified | `scripts/bench/fixture.ts`、`bench/fixtures/terminal-mini` | `npm run bench:fixture` | 3 题合成数据 |
| 不执行 runbook | implemented | `docs/development/benchmarks.md` | docs build | 当前 120 矩阵、Hearth 10 题 pilot 与 Codex 5 题兼容参考已跑；official 89×1/×5 判定本机不可行 |
| 官方 Codex 五题尝试 | attempted, blocked | `hearth-eval docs/evidence/harbor-official-codex-5-2026-12-03.json` | 5 infrastructure errors，8 retries，0 valid reward | token、成本与 pass rate 为 null，分类 `blocked_by_external_service` |
| 真实跑分安全闸 | implemented | `scripts/bench/real-run.ts`、`run-suite.ts` | `HEARTH_ALLOW_REAL_BENCH=1` 拒绝路径；预算/任务上限；报告 `budget` | 设置变量后的完整 provider 路径未本地跑 |

## Wave 5 — 多 Agent 写闭环

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| Merge pipeline | implemented | `apps/server/src/merge/merge.ts` | `merge.test.ts` 与 `merge-conformance.test.ts` | 验收在宿主执行；只支持单目标分支 |
| 任务交付验收 | implemented | `apps/server/src/scheduler/delivery-verification.ts`、`apps/server/src/evidence/verification.ts` | `delivery-verification.test.ts` | 默认做结构校验；业务规则须通过 `verification` spec 声明 |
| Writer 成员 | implemented | `apps/server/src/agent-mode.ts`、`agent-profiles.ts` | `subagents.test.ts`；`implement` 走独立 Worktree | 写成员不可再委派；最多 4 并发 |
| 预算感知委派 | implemented | `apps/server/src/delegation-budget.ts`、`subagents.ts` | `delegation-budget.test.ts`、`subagents.test.ts` | USD 需外部价格函数，否则标 `unpriced` |
| Merge UI | implemented | `apps/web/src/components/MergePanel.tsx` | `MergePanel.render.test.tsx` | 无自动冲突解决，只显示回退结果 |
| 三场景验收 | fixture_verified | `merge.test.ts` 三 writer 用例 | 2 合并、1 冲突、1 分支保留 | 用 Git 分支模拟成员，不是真实模型 |
| Eval merge cases | fixture_verified | `hearth-eval` `MERGE01–03` | `merge-cases.test.ts` | 确定性 fixture model，不是真实 agent 轨迹 |

## Wave 6 — 观测、Worker、配额

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| OpenTelemetry span | implemented | `apps/server/src/observability/tracing.ts`、`app.ts` native 包装 | `tracing.test.ts`；task/run/turn/model/tool 树 | 无 OTLP collector；Codex/DSH 无同类 span |
| Prometheus histograms | implemented | `apps/server/src/observability/metrics.ts` | `metrics.test.ts`；`/api/metrics/prometheus` | cost 未从所有路径自动记账 |
| 结构化日志 | implemented | `apps/server/src/observability/logger.ts` | `logger.test.ts`；merge/worker 路由已接入 | 旧 console 调用尚未全部替换 |
| Trace query API | implemented | `apps/server/src/app.ts` `/api/observability/*` | `observability-routes.test.ts` | 内存 exporter，重启清空 |
| Observability UI | implemented | `apps/web/src/components/DiagnosticsPanel.tsx`（设置 → 诊断） | `DiagnosticsPanel.render.test.tsx` | 无持久化历史与跨进程 trace |
| Worker registry / lease / dispatch | implemented | `apps/server/src/workers/registry.ts`、`client.ts`、HTTP 路由 | `registry.test.ts` 3 场景；`client.test.ts` 4 场景 | registry 为单进程内存；远程客户端已实现，未跑跨机部署 |
| Tenant token / quota | implemented | `apps/server/src/tenants/quota.ts`、`scheduler.ts` | `quota.test.ts`、路由 token scope；scheduler 真实 run acquire/release/usage | local 默认并发 2；USD 配额需 provider pricing 才能精确记账 |
| 100 并发 soak | fixture_verified | `scripts/soak-100.ts` | `npm run bench:soak`、`apps/server/src/soak.test.ts` | fake model/tools，非真实 provider |
| Ops 文档 | implemented | `docs/operations/observability.md`、`docs/operations/capacity.md` | 与指标名/桶一致 | SLO 为内部目标，未做真实压测 |

## Wave 7 — ACI、Token、工具检索、记忆

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 工具元数据注册表 | implemented | `packages/agent-runtime/src/tool-metadata.ts` | `tool-metadata.test.ts` 4 项；`tools.test.ts` lint | 新工具必须登记，否则 lint 失败 |
| 参数修复与 coercion | implemented | `packages/agent-runtime/src/tool-arguments.ts` | `tool-arguments.test.ts` 5 项；runtime 拒绝路径 | 只修复一次，仍失败则记 `tool.rejected` |
| 统一 token 估算 + provider 锚点 | implemented | `packages/agent-runtime/src/tokens.ts` | `tokens.test.ts` 3 项；预算/压缩复用 | 仍是估算，不是各厂商精确 tokenizer |
| Prompt cache breakpoint | implemented | `packages/agent-runtime/src/prompt-cache.ts`、`model-client.ts` | `prompt-cache.test.ts`；协议测试 | OpenAI 仅官方域名加 `prompt_cache_key` |
| 工具检索 / rerank | implemented | `packages/agent-runtime/src/tool-retrieval.ts`、`harness/tool-catalog.ts` | `tool-retrieval.test.ts` 5 项；`tool.selection` 事件 | 默认 lexical+rerank，向量 lane 需调用方注入 |
| Library HNSW + SQLite 持久化 | implemented | `apps/server/src/library/hnsw.ts`、`service.ts` | `hnsw.test.ts` 7 项（含 10k 查询与持久化回载）；service/routes 测试 | 持久化上限可经 `HEARTH_HNSW_PERSIST_MAX_NODES` 调整，默认 10k；索引空时回退暴力 cosine |
| Memory 混合召回 + RRF + 衰减 | implemented | `apps/server/src/memory-recall.ts`、`memory.ts`、`library/embedding.ts` | `memory-recall.test.ts` 7 项；`memory.test.ts` 31 项 | 有 bge provider 时走真语义 cosine；模型未就绪时回退本地 n-gram，并带停用词/IDF |
| Memory 冲突 / 衰减 / 来源 UI | implemented | `apps/web/src/pages/MemoryPage.tsx`、`apps/web/src/lib/api.ts`、`styles/memory.css` | `MemoryPage.render.test.tsx` | 支持新建、确认、编辑、遗忘与冲突裁决 |
| MEM/TOOL A/B fixture | fixture_verified | `hearth-eval packages/eval-core/src/memory-tool-ab.test.ts`、`hearth-eval docs/archive/reports/wave-7-memory-tool-ab.md` | 可复算 paired delta；seed 20261130 | 合成 fixture，不是模型跑分 |

## Wave 8 — 结构性重构

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 文件行数与包边界门禁 | implemented | `scripts/check-file-size.mjs`、CI `lint:filesize` | 新文件 >1500 行失败；存量基线棘轮；包不得 import apps | 债务清单已清空，最大核心文件 1486 行 |
| eventlog store 拆分 | implemented | `packages/eventlog/src/database.ts`、`store/*` | `database.ts` 5994→15 行；`database.test.ts` 22 条 | HearthStore 继承链保留兼容 API |
| Scheduler 拆分 | implemented | `apps/server/src/scheduler.ts`、`scheduler/loop.ts`、`run-task.ts`、`run-attempt.ts`、`runtime-events.ts`、`state-machine.ts` | scheduler 53 pass / 15 skip；状态机 7 条迁移矩阵 | 核心仍由 `SchedulerHost` 门面统一装配 |
| Executor 产物规范化拆分 | implemented | `apps/server/src/evidence/deliverable-normalization.ts` | `native-executor.test.ts`；`native-executor.ts` 2043→1091 行 | 业务字段别名集中在 evidence 兼容层，执行器不直接修补 |
| repository 接口与迁移执行器 | implemented | `store/meta-repository.ts`、`store/repositories.ts`、`migrations/runner.ts` | 迁移 up/down 测试；meta repository 委托 | 公共 HearthStore 方法保持兼容 |
| ChatPage / core types / tools / runtime 拆分 | implemented | `apps/web/src/pages/chat/*`、`packages/core/src/types/*`、`packages/agent-runtime/src/tools/*`、`runtime/helpers.ts` | web build；typecheck；tools 94 条；runtime 67 条 | 全部核心文件 <1500 |
| 拆分顺序 ADR | implemented | `docs/archive/adr/0010-refactor-sequence.md` | 状态与债务清单已更新为完成 | Wave 8 债务清单为空 |
| EV runner / store 按域拆分 | implemented | `apps/eval-server/src/runner/*`、`store/*` | EV 297 条测试；typecheck；pack:check | EvalStore 继承链保持公共 API |

## Wave 9 — 数据、CLI、报告

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 轨迹导出 SFT/DPO | implemented | `scripts/data/export-trajectories.ts`、`packages/agent-runtime/src/trajectory-export.ts` | `trajectory-export.test.ts` 4 条；`npm run data:export` | 无真实训练数据；DPO 只来自显式 `task.preference` |
| 持久执行技术报告 | implemented | `docs/architecture/system/durable-execution.md` | docs build | 崩溃矩阵为故障注入，不是真实断电 |
| Cassette 重放技术报告 | implemented | `docs/architecture/system/cassette-replay.md` | docs build；`harness/cassette.test.ts` | 无真实 provider cassette |
| 八分钟离线演示 runbook | implemented | `docs/guides/demo.md` | 命令与本仓 scripts 对齐；31.3s 离线演示；README 与[技术报告环境分层图](/evidence/technical-report) | 演示结果来自故障注入，不是真实断电 |

## Wave 10 — 发布收口

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| README 证据优先 | implemented | `README.md` | 当前运行时数字、自动测试、场景、崩溃恢复与文档入口 | 人工评审与 official 全量 benchmark 属于 eval 侧，未完成状态在那边维护 |
| CONTRIBUTING / SECURITY | implemented | `CONTRIBUTING.md`、`SECURITY.md` | 规则与门禁命令 | 无 CLA |
| Release artifact audit | implemented | `scripts/release-audit.mjs`、`npm run release:audit` | 必需文件/版本/脚本检查 | `--strict` 未进 CI |
| 安装包验收 | implemented | `scripts/build-server.mjs`、`docs/releases/install-acceptance.md` | 0.9.0 安装包构建成功；静默安装 exit 0；FileVersion 0.9.0 | 未签名；干净机与自动更新未验收 |

