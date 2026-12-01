# Hearth：可恢复 Agent 运行时的设计与证据

版本：0.9.0 预发布线  
日期：2026-12-01  
范围：`hearth-os` + `hearth-eval`  
状态：机制已实现并有真实本地运行记录；2026-12-01 完成 120 次真实模型消融矩阵（单网关/单模型），外部 pilot 与人工校准仍未执行，本文不补数字。

## 摘要

Hearth 不是一个聊天应用，而是一个以任务为中心的执行控制面。它把一次 Agent 任务拆成可持久化的目标、租约、操作账本、检查点、产物和外部回执，并用同一套证据回答三个问题：

1. 失败后能不能接着做，而不是重放副作用？
2. 长程任务在 30–60 步后还稳不稳？
3. 评测数字能不能复核，还是只是一次性 demo？

本文给出系统设计、已经跑过的证据、明确的负结果和未完成项。核心结论是：**崩溃安全与证据链已经在单元/集成层闭环；机制收益（账本、延迟工具、压缩）与外部可比性尚未用真实模型测量，因此不作因果声明。**

## 1. 问题

多数 Agent 项目在 demo 阶段能完成一次任务，但在材料审阅和技术面会遇到四个追问：

- 模型调用超时或进程被杀后，下一次启动会不会把同一笔写操作再做一遍？
- 30 步以后，上下文、工具目录和错误恢复还受控吗？
- 评测的失败样本能不能回看现场，还是只剩一个分数？
- judge 和人类一致吗，还是作者自己评自己？

Hearth 的设计把这些问题变成运行时原语，而不是事后补日志。

## 2. 系统

### 2.1 分层

```
Web 控制面（React/Vite）
  ↓ REST + SSE
Fastify API + HostKernel（宿主租约、阶段化恢复）
  ↓
Scheduler（状态机、租约、重试、预算）
  ↓
Agent Runtime（工具循环、上下文、压缩、checkpoint）
  ↓
操作账本（prepare → dispatch → settle）
  ↓
Sandbox Provider（Windows AppContainer / Docker）
```

单一事件日志（SQLite `events`）是界面状态的写权威；检查点是物化视图，损坏时按 `event_seq` 回放重建。评测仓库只通过版本化 HTTP 读 OS 证据，不直接碰 OS SQLite。

### 2.2 操作账本

每个有副作用的工具调用经过三段：

- `prepare`：记录工具、参数摘要、目标资源。
- `dispatch`：标记“已意图发出”，写入 T1。
- `settle`：写入结果、回执或 `unknown`，写入 T2。

崩溃窗口决定恢复语义：

| 崩溃点 | 恢复行为 |
|---|---|
| prepare 前 | 未触碰工具，可安全重试 |
| dispatch 前 | T1 未提交，可安全重试 |
| T1 后、副作用前 | 标 `unknown`，拒绝自动重放 |
| 副作用后、T2 前 | 标 `unknown`，要求对账 |
| settle 后、进程重启 | 结果已持久，拒绝重放 |
| 超时/取消 | 记录 `unknown`，不假设未发生 |

`runtime-operations.test.ts` 覆盖 11 个场景，其中 8 个是崩溃/恢复点；每个都断言“不重复副作用”，而不是只断言异常类型。

### 2.3 长程题族

`eval/catalog/v2/cases/LONG-*` 现有 17 道题：10 道领域长程 + 7 道机制题（2 压缩、2 工具选择、2 成本预算、1 权限），其中 3 道恢复题同时进入消融矩阵。共同约束：

- 领域题 `maxSteps >= 30`、`maxToolCalls >= 30`、`timeoutMs` 600–900s；机制题按触发点单独设预算（如 `LONG-TOOL-01` 25 次工具调用、`LONG-COST-01` 60k token）。
- `requireNoErrors: false`：允许第一次失败，考恢复而不是考一次成功。
- 3 道恢复题：`LONG-CODE-03`（checkpoint/批量/--dry-run）、`LONG-OPS-01`（40 行日志根因）、`LONG-OPS-02`（30 资产批量改名），各自带 `recovery.json`，声明 6 个崩溃点并对齐 OS 的 `e2e/longrun/matrix.test.ts`。
- command grader 通过 `spawnSync` 在 workspace 内执行 `verify.mjs`，支持退出码、stdout、stderr 断言；catalog 测试对消融矩阵 10 道题的 golden 全部执行。

### 2.4 证据留存

每次 run 在 artifact outputDir 写：

| 文件 | 内容 |
|---|---|
| `manifest.json` | case/run/task、时间分段、usage、cost、outcome、artifact sha256 |
| `trace.json` | 事件序列（工具、错误、状态） |
| `graders.json` | deterministic/judge 逐项结果与理由 |
| `stdout.log` / `stderr.log` | 运行输出 |

保留策略默认 200 个 run，实验终态时清理最旧的非当前实验目录。写入失败不致命，记 `run.evidence-error`，避免评测因为磁盘问题整体失败。

## 3. 方法

### 3.1 口径

三个通过率口径已统一为：

- `passRateResolved = passed / (passed + failed + error)`
- `passRateAll = passed / total`
- `unresolvedCount = total - resolved`

`blocked`、`needs_review`、`cancelled` 不计入 resolved 分母，单独报告。单测固定 3 passed / 2 failed / 5 blocked → 60%，而不是 30%。

### 3.2 统计

- Wilson 95% 区间用于单变体成功率。
- paired bootstrap（2000 次重采样、seed=42、95% percentile）用于同题同重复的变体差值。
- 只对两侧都 resolved 的配对做 bootstrap；缺失配对不插值。

### 3.3 成本

`usage_json` 增加 `cachedInputTokens`、`cacheWriteInputTokens`、`reasoningTokens`；`config/pricing.json` 保存 DeepSeek 官方峰值单价快照（2026-11-30）。`getCost(taskId)` 调 OS `/api/cost/tasks/:taskId`，汇总 `usd` 与 `pricingSnapshotId`；无定价 entry 返回 `usd=null`，不把 0 当免费。

## 4. RQ 与结果

### RQ1：操作账本能否把崩溃后的重复副作用降到 0？

**已测：** 11 个运行时操作场景，8 个崩溃点，全部通过；生产账本 145 条操作中 140 settled、5 unknown，unknown 不被自动重放。

**2026-12-01 真实矩阵：** baseline 30 次运行共 238 次副作用调用、18 次重复；逐 run 平均重复率 4.6%（聚合 18/238 = 7.6%）。`ledger-off` 225 次、17 次重复；逐 run 平均 4.9%（聚合 7.6%）。配对差 **-1.4 pp（95% CI -4.1–0.8 pp）**，区间跨 0。真实模型长程任务没有显示账本降低重复副作用。

**结论：** 机制在确定性故障注入下成立；真实 120 矩阵中账本的重复副作用收益不成立，不能写“账本把 X% 降到 0”。

### RQ2：延迟工具目录能否降 token/轮而不降成功率？

**已执行，负结果。** `tools-deferred` 30 次运行客观通过 28/30，baseline 26/30；平均输入 token **75,126 vs 63,876**（高约 17.6%），总成本 $0.26 vs $0.18。延迟工具目录没有降低输入 token，反而增加；不能声称 token 收益，只能报告通过率有 +5.3 pp 的正向信号（3 次重复，区间不足以确认）。

### RQ3：上下文压缩是否省 token，是否引入协议错误？

**已测的负结果：** 历史 OS 事件中 90 次 `runtime.compacted` end，90/90 `compacted:false`。压缩机制执行了检查，但没有真正压缩。因此不能引用历史“压缩省了 X%”。

**2026-12-01 真实矩阵（正向信号）：** `context-compact` 30/30 客观通过，baseline 26/30；平均输入 token **46,296 vs 63,876**（低约 27.5%），真实压缩 **0.10 次/run**（3 次 / 30 runs），总成本 $0.15 vs $0.18。只有 3 次重复、单模型单网关，不能外推；历史 90/90 no-op 仍然保留为负结果。

### RQ4：judge 与人类一致吗？

**现状：** judge 评分 258 条，118 通过；`human_reviews` 0 条。规则检查器在 200 条作者语料上 κ=1.0，但那是“规则 vs 作者标签”，不是“LLM judge vs 人类”。

**已导出：** 50 条盲评候选 `eval/calibration/human-review-packet.jsonl`。但历史 run 产物已被 retention 清理，`artifactAvailability` 0/50 present；这批样本不可用于 κ。`docs/reports/human-review.md` 明确写 0 决策、κ 未计算。

**结论：** 不能声称 judge 已校准。需要真实跑分后重新导出 ≥30 条有产物的样本，由作者 + 1 位独立评审双盲完成。

## 5. 结果汇总

| 项目 | 数值 | 证据等级 |
|---|---:|---|
| 操作账本 settled / unknown | 140 / 5 | 真实生产记录 |
| 崩溃点覆盖 | 8 | 单元/集成测试 |
| 重复副作用 | 逐 run 平均 baseline 4.6% / ledger-off 4.9%（120 次真实 run） | 真实矩阵；聚合 18/238 与 17/225 均为 7.6% |
| 评测题 | 70（17 长程：10 领域 + 7 机制） | catalog 校验 |
| 消融计划 | 120 runs（4 变体 × 10 题 × 3 次） | 计划文件 |
| 消融执行 | **120/120，$0.7681，7 条失败（6 预算 + 1 grader 误杀）** | 真实网关 + Docker 矩阵 |
| judge 评分 | 258（118 pass） | 历史 DB |
| 人工复核 | 0 | DB |
| Docker 真实容器 | 2/2（Windows + Linux CI） | 真实 `docker run` |
| Harbor pilot | 未执行 | Harbor 数据集/容器未接通 |

## 6. 负结果

1. **压缩 90/90 no-op。** 机制存在，但没有真实压缩；任何“省 token”表述在此快照上都不成立。
2. **judge 不稳定。** 258 条 judge 中 28 条整批 0 通过；历史 `judge-unavailable` 51 次、`judge-retry` 88 次（复核原因分布）。这不是模型能力，是评测基础设施噪音。
3. **产物全丢。** 327/327 历史 `output_dir` 不存在。保留策略从新 run 才开始生效；旧数据不能做 failure taxonomy。
4. **Docker 首次真跑失败。** 宿主 `PATH` 泄漏进容器导致 entrypoint 127；合同测试发现不了，真实容器才发现。修复后 Windows 2/2。
5. **Linux CI 又暴露 uid 错配。** 容器默认 `node` 用户（uid 1000）写 runner 用户的 0700 临时工作区被拒，容器退出码仍是 0；改为 POSIX 宿主上传 `--user <uid>:<gid>` 后 Linux CI 2/2。两个失败都说明合同测试替代不了真实容器。

## 7. 限制

- 真实矩阵只覆盖一个网关（`amr-link.open-design.ai`）、一个模型（`deepseek-v4.1-flash`）、一台 Windows 宿主 + Docker；不能外推为模型排名。
- 120 次运行有 22 次 `needs_review`（0.2 抽样），客观分与严格 `passed` 分列；不能把抽样当失败或当通过。
- 人评样本无产物，κ 不可计算；独立评审人未指定。
- Docker 已在 Windows Docker Desktop 与 GitHub Actions `ubuntu-latest` 原生 Docker 复验（2/2，run 46416106003）；云主机内核不允许嵌套容器（`unshare: operation not permitted`），未在云主机复现。
- Harbor adapter 只有合同测试；没有 Harbor 数据集、没有真实 Terminal-Bench 运行。
- 历史 v1 30 题是单次、自建、小样本，不引用为通过率。

## 8. 复现

```bash
# OS 门禁
cd hearth-os
npm run version:check
npm run docs:constants:check
npm run lint:filesize
npm run knip
npm run typecheck
npm test
npm run test:merge     # 真实 git clone/commit/merge 集成套件
npm run test:sandbox   # Windows ConPTY 单独跑

# Docker 真容器
docker pull node:22-bookworm-slim
HEARTH_TEST_DOCKER=1 npx vitest run apps/server/src/sandbox/docker-integration.test.ts

# eval 门禁
cd ../hearth-eval
npm run typecheck
npm run knip
npm test
npm run ablation:plan
npm run ablation:report
npm run eval:human:status
```

`npm test` 的主套不包含 ConPTY 与 vendored Tauri 依赖；`test:sandbox` 单独串行跑。测试通过不等于真实验收完成。

## 9. 威胁与效度

- **内部效度：** 8 个崩溃点仍是确定性 hook；另有一个真实 `SIGKILL` 演示（`npm run demo:crash`）证明 T1 后、T2 前进程被杀时账本留下 `dispatched`、恢复标 `unknown`、重跑不执行工具。单个真实样本不能覆盖所有内核时序。
- **外部效度：** 70 道题是自建题，不能替代 Terminal-Bench/SWE-bench；pilot 必须标 subset。本轮 120 次真实矩阵只证明自建题上的机制表现。
- **统计效度：** 120 次执行已完成，但每个变体只有 10 题 × 3 次；`needs_review` 不计入 strict pass，配对 bootstrap 只覆盖双侧 resolved 的样本。正负结论都只在本矩阵口径内成立。
- **结论效度：** 所有“未执行”都留在表里；不用 0 代替缺失，不用旧数据倒推新成本。`LONG-PERM-01` 的 1 条 grader 误杀已在报告中单列，不静默改分。

## 10. 下一步

1. 真实 120 矩阵已完成（4 变体 × 10 题 × 3 次，$0.7681）；下一步是按 `docs/reference/results.md` 的负结果决定是否保留 `ledger-off` / `tools-deferred` 的默认配置，而不是继续加跑同一矩阵。
2. 跑 Harbor pilot 10 题 + 参考基线 5 题；`results.md` 只填有实验 ID 的六个数。
3. 真实 run 产出产物后重新 `eval:human:export`，完成 ≥30 条双盲人评，写 κ 与 false pass；当前 `human_reviews=0`。
4. 在 Linux CI runner 上复现 Docker 验收已完成（run 46416106003）；云主机内核禁止 `unshare`，保留为已知限制。
