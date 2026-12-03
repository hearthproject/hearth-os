# Hearth OS 能力证据矩阵

更新：2026-12-03。2026-11-30 的“真实模型未跑”状态已由正式 120 次消融矩阵、2026-12-03 长程与多样本续测、30 条人工评审材料、Hearth 10 题 pilot 和 Codex 结果更新，具体边界见下文。标签定义：`implemented` 有完整实现与单元/集成测试；`fixture_verified` 用确定性 fixture / fake model 端到端验证；`real_run_pending` 具备执行能力但本次未跑真实数据；`not_implemented` 当前不支持。

## Wave 0 — 基线与门禁

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 全仓 TypeScript | implemented | `tsconfig.json`、`scripts/bench/swebench.ts` | `npm run typecheck`；SWE-bench 类型修复 `a0952ed3` | 无 |
| Biome lint / format | implemented | `biome.json`、`package.json` | `npm run lint`、CI `ci.yml` | 保留既有 warning，不阻断 |
| Knip 基线报告 | implemented | `knip.json`、`npm run knip` | `npm run knip`；2026-11-30 已清零 | 动态入口与构建脚本显式 ignore |
| 覆盖率阈值与 Web 测试 | implemented | `vitest.config.ts`、`vitest.web.config.ts` | `npm run coverage`、`npm run test:web` | 阈值按当前基线设定 |
| ADR 0001–0010 | implemented | `docs/adr/` | `npm run docs:build` | — |
| 运行时常量生成 | implemented | `scripts/docs-constants.mjs` | `npm run docs:constants:check` | — |
| main CI green | implemented after final push | `.github/workflows/ci.yml` | 本地门禁通过，最终提交推送后要求同一 SHA 连续三次 success | 具体 run 链接随最终交付记录核对 |

## Wave 1 — 默认安全与跨平台沙箱

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 权限 Profile 默认 workspace | implemented | `packages/core/src/permissions.ts`、`apps/server/src/service.ts` | `packages/core/src/permissions.test.ts`、`apps/server/src/app.test.ts` | 旧字段 `fullAccess` 仅由显式 danger 产生 |
| Scheduler 不隐式提权 | implemented | `apps/server/src/scheduler.ts`、`native-executor.ts` | `apps/server/src/scheduler.test.ts`、`native-executor.test.ts` | — |
| 审批提权与审计 | implemented | `apps/server/src/app.ts`、`apps/server/src/approval-ticket.ts` | `approval-ticket.test.ts`、`app.test.ts`、`SecurityPanel.render.test.tsx` | — |
| Docker 沙箱 | implemented | `apps/server/src/sandbox/docker-sandbox.ts` | `docker-integration.test.ts` 真实容器 2/2：Windows 2026-11-30、Linux CI run 46416106003；2026-12-02 本地已校验 Node 22 镜像复验 2/2 | 仅 Linux 容器语义；镜像需预拉取 |
| Egress proxy allowlist | implemented | `apps/server/src/sandbox/egress-proxy.ts` | `egress-proxy.test.ts` | 协作式代理，不是内核级防火墙 |
| 平台矩阵 fail-closed | implemented | `apps/server/src/native-executor.ts` | `sandbox/conformance.test.ts` | macOS 无后端时显式要求 break-glass |
| 安全面板 | implemented | `apps/web/src/components/SecurityPanel.tsx`、`SecuritySettingsPanel.tsx` | `SecurityPanel.render.test.tsx` | — |
| 威胁模型与 conformance | implemented | `docs/design/sandbox.md`、`docs/security/threat-model.md`、`SECURITY.md` | `apps/server/src/sandbox/conformance.test.ts` | Linux Docker 已在 CI run 46416106003 复验 |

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

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 机制消融矩阵 4×10 | implemented + real run | `hearth-eval apps/eval-server/src/ablation-cli.ts` | 当前代码 4 实验 120/120；86 passed / 10 failed / 24 needs_review；报告见 `hearth-eval/docs/reports/ablation.md` | RQ1 不确定、RQ2 负结果、RQ3 正式矩阵真实压缩 0 |
| 真实压缩触发 | implemented + real run | `packages/agent-runtime/src/compaction.ts`、`runtime.ts` | `EXP-20261202103904-a0377f`：3 + 5 次真实压缩，两题 objective 100 | 辅助实验，不代表正式矩阵收益；v1 错误阈值作废 |
| 受控压缩收益 | implemented + real run | `hearth-eval docs/reports/on-machine-continuation-2026-12-03.md` | 6 对，28 vs 33 compactions，输入差 -19,388（-52,854 到 +5,662） | 两侧 strict pass 均 0，未证明收益 |
| 600–900 秒轨迹 | implemented + real run | `hearth-eval LONG-STRESS-01` | 746,424 ms 与 748,184 ms，四阶段 scrypt，objective/judge 100 | 两条均 `needs_review` |
| 重复副作用率 RQ1 指标 | implemented | `hearth-eval packages/eval-core/src/trace.ts`、`variant-lab.ts` | `trace.test.ts`、`variant-lab.test.ts` 正负 delta | 依赖 `tool.call` 的 effect/target，缺字段时不计入 |
| 独立 Native 真实评测 | implemented + real run | `hearth-eval apps/eval-server/src/native-*.ts`、`packages/eval-core/src/native-agent.ts` | 历史 smoke 3/3；新增 `EXP-20261203002438-a3193a` 为 3 passed / 4 failed / 2 needs_review | strict 3/9，resolved 3/7；仍缺第二 provider 与人工复核 |
| 桌面 Markdown / 订单 CSV 交付验收 | implemented + real run | `hearth-eval apps/eval-server/src/acceptance-*.ts` | 历史两项真实交付 passed；新增列结构、缺列、坏引号、失败修复、重复交付与重启测试；Desktop 多样本 strict 2/10 | 不代表任意桌面自动化或 CSV 结构 |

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
| 不执行 runbook | implemented | `docs/guides/基准测试说明.md` | docs build | 当前 120 矩阵、Hearth 10 题 pilot 与 Codex 5 题兼容参考已跑；official 89×1/×5 判定本机不可行 |
| 官方 Codex 五题尝试 | attempted, blocked | `hearth-eval docs/evidence/harbor-official-codex-5-2026-12-03.json` | 5 infrastructure errors，8 retries，0 valid reward | token、成本与 pass rate 为 null，分类 `blocked_by_external_service` |
| 真实跑分安全闸 | implemented | `scripts/bench/real-run.ts`、`run-suite.ts` | `HEARTH_ALLOW_REAL_BENCH=1` 拒绝路径；预算/任务上限；报告 `budget` | 设置变量后的完整 provider 路径未本地跑 |

## Wave 5 — 多 Agent 写闭环

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| Merge pipeline | implemented | `apps/server/src/merge/merge.ts` | `merge.test.ts` 与 `merge-conformance.test.ts` | 验收在宿主执行；只支持单目标分支 |
| Writer 成员 | implemented | `apps/server/src/agent-mode.ts`、`agent-profiles.ts` | `subagents.test.ts`；`implement` 走独立 Worktree | 写成员不可再委派；最多 4 并发 |
| 预算感知委派 | implemented | `apps/server/src/delegation-budget.ts`、`subagents.ts` | `delegation-budget.test.ts`、`subagents.test.ts` | USD 需外部价格函数，否则标 `unpriced` |
| Merge UI | implemented | `apps/web/src/components/MergePanel.tsx` | `MergePanel.render.test.tsx` | 无自动冲突解决，只显示回退结果 |
| 三场景验收 | fixture_verified | `merge.test.ts` 三 writer 用例 | 2 合并、1 冲突、1 分支保留 | 用 Git 分支模拟成员，不是真实模型 |
| Eval merge cases | fixture_verified | `hearth-eval` `MERGE01–03` | `merge-cases.test.ts` | 确定性 fixture model，不是真实 agent 轨迹 |

## Wave 6 — 观测、Worker、配额

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| OpenTelemetry span | implemented | `apps/server/src/observability/tracing.ts`、`app.ts` native 包装 | `tracing.test.ts`；task/run/turn/model/tool 树 | 无 OTLP collector；Codex/DSH 无同类 span |
| Prometheus histograms | implemented | `apps/server/src/observability/metrics.ts` | `metrics.test.ts`；`/api/metrics/prometheus` | sandbox/cost 未从所有路径自动记账 |
| 结构化日志 | implemented | `apps/server/src/observability/logger.ts` | `logger.test.ts`；merge/worker 路由已接入 | 旧 console 调用尚未全部替换 |
| Trace query API | implemented | `apps/server/src/app.ts` `/api/observability/*` | `observability-routes.test.ts` | 内存 exporter，重启清空 |
| Observability UI | implemented | `apps/web/src/pages/ObservabilityPage.tsx` | `ObservabilityPage.render.test.tsx` | 无持久化历史与跨进程 trace |
| Worker registry / lease / dispatch | implemented | `apps/server/src/workers/registry.ts`、`client.ts`、HTTP 路由 | `registry.test.ts` 3 场景；`client.test.ts` 4 场景 | registry 为单进程内存；远程客户端已实现，未跑跨机部署 |
| Tenant token / quota | implemented | `apps/server/src/tenants/quota.ts`、`scheduler.ts` | `quota.test.ts`、路由 token scope；scheduler 真实 run acquire/release/usage | local 默认并发 2；USD 配额需 provider pricing 才能精确记账 |
| 100 并发 soak | fixture_verified | `scripts/soak-100.ts` | `npm run bench:soak`、`apps/server/src/soak.test.ts` | fake model/tools，非真实 provider |
| Ops 文档 | implemented | `docs/ops/observability.md`、`docs/ops/capacity.md` | 与指标名/桶一致 | SLO 为内部目标，未做真实压测 |

## Wave 7 — ACI、Token、工具检索、记忆

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 工具元数据注册表 | implemented | `packages/agent-runtime/src/tool-metadata.ts` | `tool-metadata.test.ts` 4 项；`tools.test.ts` lint | 新工具必须登记，否则 lint 失败 |
| 参数修复与 coercion | implemented | `packages/agent-runtime/src/tool-arguments.ts` | `tool-arguments.test.ts` 5 项；runtime 拒绝路径 | 只修复一次，仍失败则记 `tool.rejected` |
| 统一 token 估算 + provider 锚点 | implemented | `packages/agent-runtime/src/tokens.ts` | `tokens.test.ts` 3 项；预算/压缩复用 | 仍是估算，不是各厂商精确 tokenizer |
| Prompt cache breakpoint | implemented | `packages/agent-runtime/src/prompt-cache.ts`、`model-client.ts` | `prompt-cache.test.ts`；协议测试 | OpenAI 仅官方域名加 `prompt_cache_key` |
| 工具检索 / rerank | implemented | `packages/agent-runtime/src/tool-retrieval.ts`、`harness/tool-catalog.ts` | `tool-retrieval.test.ts` 5 项；`tool.selection` 事件 | 默认 lexical+rerank，向量 lane 需调用方注入 |
| Library HNSW + SQLite 持久化 | implemented | `apps/server/src/library/hnsw.ts`、`service.ts` | `hnsw.test.ts` 7 项（含 10k 查询与持久化回载）；service/routes 测试 | 持久化上限可经 `HEARTH_HNSW_PERSIST_MAX_NODES` 调整，默认 10k；索引空时回退暴力 cosine |
| Memory 混合召回 + RRF + 衰减 | implemented | `apps/server/src/memory-recall.ts`、`memory.ts` | `memory-recall.test.ts` 6 项；`memory.test.ts` 26 项 | dense lane 是本地 n-gram，不是 provider embedding |
| Memory 冲突 / 衰减 / 来源 UI | implemented | `apps/web/src/pages/MemoryPage.tsx`、`styles/memory.css` | `MemoryPage.render.test.tsx` | 只读面板；冲突解决仍走 API |
| MEM/TOOL A/B fixture | fixture_verified | `hearth-eval packages/eval-core/src/memory-tool-ab.test.ts`、`docs/reports/wave-7-memory-tool-ab.md` | 可复算 paired delta；seed 20261130 | 合成 fixture，不是模型跑分 |

## Wave 8 — 结构性重构

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 文件行数与包边界门禁 | implemented | `scripts/check-file-size.mjs`、CI `lint:filesize` | 新文件 >1500 行失败；存量基线棘轮；包不得 import apps | 债务清单已清空，最大核心文件 1486 行 |
| eventlog store 拆分 | implemented | `packages/eventlog/src/database.ts`、`store/*` | `database.ts` 5994→15 行；`database.test.ts` 22 条 | HearthStore 继承链保留兼容 API |
| Scheduler 拆分 | implemented | `apps/server/src/scheduler.ts`、`scheduler/loop.ts`、`run-task.ts`、`run-attempt.ts`、`runtime-events.ts`、`state-machine.ts` | scheduler 53 pass / 15 skip；状态机 7 条迁移矩阵 | 核心仍由 `SchedulerHost` 门面统一装配 |
| Executor 沙箱与产物规范化拆分 | implemented | `apps/server/src/sandbox/native-sandbox.ts`、`evidence/deliverable-normalization.ts` | `native-executor.test.ts`；`native-executor.ts` 2043→1091 行 | 业务字段别名集中在 evidence 兼容层，执行器不直接修补 |
| repository 接口与迁移执行器 | implemented | `store/meta-repository.ts`、`store/repositories.ts`、`migrations/runner.ts` | 迁移 up/down 测试；meta repository 委托 | 公共 HearthStore 方法保持兼容 |
| ChatPage / core types / tools / runtime 拆分 | implemented | `apps/web/src/pages/chat/*`、`packages/core/src/types/*`、`packages/agent-runtime/src/tools/*`、`runtime/helpers.ts` | web build；typecheck；tools 94 条；runtime 67 条 | 全部核心文件 <1500 |
| 拆分顺序 ADR | implemented | `docs/adr/0010-refactor-sequence.md` | 状态与债务清单已更新为完成 | Wave 8 债务清单为空 |
| EV runner / store 按域拆分 | implemented | `apps/eval-server/src/runner/*`、`store/*` | EV 297 条测试；typecheck；pack:check | EvalStore 继承链保持公共 API |

## Wave 9 — 数据、CLI、报告

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| 轨迹导出 SFT/DPO | implemented | `scripts/data/export-trajectories.ts`、`packages/agent-runtime/src/trajectory-export.ts` | `trajectory-export.test.ts` 4 条；`npm run data:export` | 无真实训练数据；DPO 只来自显式 `task.preference` |
| 持久执行技术报告 | implemented | `docs/reports/durable-execution.md` | docs build | 崩溃矩阵为故障注入，不是真实断电 |
| Cassette 重放技术报告 | implemented | `docs/reports/cassette-replay.md` | docs build；`harness/cassette.test.ts` | 无真实 provider cassette |
| 八分钟离线演示 runbook | implemented | `docs/guides/八分钟离线演示.md` | 命令与本仓 scripts 对齐；31.3s 离线演示；README 与[技术报告环境分层图](/reports/technical-report) | 演示结果来自故障注入，不是真实断电 |

## Wave 10 — 发布收口

| 能力 | 证据等级 | 代码位置 | 测试/证据 | 已知限制 |
| --- | --- | --- | --- | --- |
| README 证据优先 | implemented | `README.md` | 当前数字、正式矩阵、Native、交付验收、pilot 与文档链接 | 人工评审、真实 >600s、Native 多样本与 official 全量 benchmark 未完成 |
| CONTRIBUTING / SECURITY | implemented | `CONTRIBUTING.md`、`SECURITY.md` | 规则与门禁命令 | 无 CLA |
| Release artifact audit | implemented | `scripts/release-audit.mjs`、`npm run release:audit` | 必需文件/版本/脚本检查 | `--strict` 未进 CI |
| 安装包验收 | implemented | `scripts/build-server.mjs`、`docs/releases/install-acceptance.md` | 0.9.0 安装包构建成功；静默安装 exit 0；FileVersion 0.9.0 | 未签名；干净机与自动更新未验收 |
