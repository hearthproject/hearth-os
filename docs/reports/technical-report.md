# Hearth：可恢复 Agent 运行时的设计与证据

版本：0.9.0 预发布线  
日期：2026-12-02
范围：`hearth-os` + `hearth-eval`  
状态：机制已实现并有真实本地运行记录；2026-12-02 当前代码完成 120 次正式消融矩阵，3 道恢复题完成 eval 级 `unknown` 验收，3 个 Native smoke case 与桌面/订单 CSV 交付验收全部通过，Hearth Terminal-Bench official-flow pilot 为 8/10，条件兼容汇总为 10/10，Codex 参考兼容子集为 5/5。作者/独立双人评审和真实 >600 秒轨迹仍未完成。

## 摘要

Hearth 不是一个聊天应用，而是一个以任务为中心的执行控制面。它把一次 Agent 任务拆成可持久化的目标、租约、操作账本、检查点、产物和外部回执，并用同一套证据回答三个问题：

1. 失败后能不能接着做，而不是重放副作用？
2. 长程任务在 30–60 步后还稳不稳？
3. 评测数字能不能复核，还是只是一次性 demo？

本文给出系统设计、已经跑过的证据、明确的负结果和未完成项。核心结论是：**崩溃安全与证据链已在单元、集成和 eval 级恢复运行中形成闭环；机制收益（账本、延迟工具、压缩）仍未得到稳定正收益，因此不作因果声明。**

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

![主机、Agent 与外部系统分层环境图](/evidence/host-agent-environment-map.png)

补充图描述模型、Agent Runtime、Context、工具、权限和本地/云上系统的环境边界，内部调度与账本结构以上图为准。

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

`eval/catalog/v2/cases/LONG-*` 现有 18 道题：11 道领域长程 + 7 道机制题（2 压缩、2 工具选择、2 成本预算、1 权限），其中 3 道恢复题同时进入消融矩阵。共同约束：

- 领域题 `maxSteps >= 30`、`maxToolCalls >= 30`、`timeoutMs` 600–900s；机制题按触发点单独设预算（如 `LONG-TOOL-01` 25 次工具调用、`LONG-COST-01` 60k token）。
- 内置 long-horizon 变体把 maxTurns 放宽到 80、maxToolCalls 放宽到 400，并关闭自动重试；它不进入 120 次机制矩阵，避免在 60 步上限内成为空操作。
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

**已测：** 11 个运行时操作场景与 6 点长跑矩阵联合覆盖 8 个不同故障注入边界，全部通过；生产账本 145 条操作中 140 settled、5 unknown，unknown 不被自动重放。2026-12-02 的 `EXP-20261202095736-e6a1da` 进一步在 eval 级对 3 道恢复题注入 dispatch 后的 `SIGKILL`，3/3 运行均为 `unknown`，均保留 `dispatched` 账本事实和 `operation.unknown` trace event。

**2026-12-02 正式矩阵：** baseline 在 194 次副作用调用中有 11 次重复，逐 run 重复率 3.9%；`ledger-off` 在 212 次中有 17 次重复，逐 run 重复率 4.7%。配对差 **+0.9 pp（95% CI -1.7 到 +3.9 pp，n=30）**，区间跨 0。当前代码没有显示账本降低重复副作用。

**结论：** 崩溃恢复语义在确定性故障注入和 3 道真实 eval 级恢复运行中成立；当前正式矩阵中账本的重复副作用收益不成立，不能写“账本把 X% 降到 0”。

### RQ2：延迟工具目录能否降 token/轮而不降成功率？

**已执行，负结果。** `tools-deferred` 平均输入 **59,278 tokens**，baseline **43,125**，配对差 **+16,154（95% CI +5,812 到 +26,944，n=30）**。配对通过率差 **-11.8 pp（-29.4 到 0.0 pp，n=17，excluded=13）**，耗时配对差 **+8,333 ms（-5,488 到 +22,652）**，成本增加 **$0.0028/run（+$0.0018 到 +$0.0038）**。延迟工具目录增加输入和成本，且没有显示成功率收益，这是明确负结果。

### RQ3：上下文压缩是否省 token，是否引入协议错误？

**已测的负结果：** 历史 OS 事件中 90 次 `runtime.compacted` end，90/90 `compacted:false`。压缩机制执行了检查，但没有真正压缩。因此不能引用历史“压缩省了 X%”。

**2026-12-02 正式矩阵：** `context-compact` 通过率 **95.8%**，baseline **86.4%**，配对差 **+11.8 pp（95% CI 0.0 到 +29.4 pp，n=17，excluded=13）**；平均输入 **40,598 vs 43,125 tokens**，配对差 **-2,526（95% CI -11,822 到 +6,130，n=30）**。120 runs 的真实压缩次数为 **0**。机制没有触发，因此正向点估计不能归因于压缩，稳定因果收益未证明。

**辅助触发实验：** 修复显式 `compactTriggerTokens` 后，`EXP-20261202103904-a0377f` 在 32,768 窗口、8,000 触发线下分别产生 **3 次和 5 次真实压缩**。两题 objective score 均为 100，均完整读取全文并通过 command grader。旧 v1 实验因 1-token 错误阈值无效。该实验证明触发链有效，不证明 token-saving 或成功率收益。

### RQ4：judge 与人类一致吗？

**现状：** 历史 judge 评分 258 条，118 通过。新人工评审包已补齐 30/30 产物并完成 Judge 30/30，但作者与独立评审各 0/30，数据库 `human_reviews` 仍为 0。规则检查器在 200 条作者语料上 κ=1.0，那是“规则 vs 作者标签”，不是“LLM judge vs 人类”。

**已导出：** 30 条有产物的盲评样本 `eval/calibration/human-review-packet.jsonl`。`artifactAvailability=30/30`，Judge=30/30，author=0/30，independent=0/30。`docs/reports/human-review.md` 明确写 not ready to score，reviewer κ、judge-human κ、false pass/fail 均未计算。

**结论：** 不能声称 judge 已校准。30 条样本已从新 run 导出且产物与 Judge 均齐全，仍需作者 + 1 位独立评审双盲完成决策。

## 5. 结果汇总

| 项目 | 数值 | 证据等级 |
|---|---:|---|
| 操作账本 settled / unknown | 140 / 5 | 真实生产记录 |
| 崩溃点覆盖 | 8 | 单元/集成测试 |
| 重复副作用 | 逐 run 平均 baseline 3.9% / ledger-off 4.7%（120 次真实 run） | 聚合 11/194 与 17/212 |
| 评测题 | 71（18 长程：11 领域 + 7 机制） | catalog 校验 |
| 机制消融矩阵 | 120 runs（4 变体 × 10 题 × 3 次） | 当前代码正式运行 |
| 消融执行 | **120/120，$0.642507，86 passed / 10 failed / 24 needs_review** | 当前代码 + 真实网关 + Docker 矩阵 |
| judge 评分 | 258（118 pass） | 历史 DB |
| 人工复核 | 0 | DB |
| Docker 真实容器 | 2/2（本地已校验 Node 22 镜像） | 真实 `docker run`；官方 `node:22-bookworm-slim` 拉取超时，本地以同一已验证镜像建立标签 |
| Eval 级恢复 | 3/3 `unknown`，3/3 dispatched evidence | `EXP-20261202095736-e6a1da` |
| 压缩触发辅助实验 | 3 + 5 次真实压缩，objective 100/100 | `EXP-20261202103904-a0377f`，只证明触发 |
| 受控压缩 6 对 | baseline/target 均 0 strict；输入差 -19,388（-52,854 到 +5,662） | `EXP-20261203003700-031f0d`、`EXP-20261203004507-c70c43` |
| 600–900 秒真实轨迹 | 2 条 `needs_review`，746,424 / 748,184 ms | 四阶段 scrypt，objective/judge 100 |
| Native 多样本 | 3/9 strict，3/7 resolved | `EXP-20261203002438-a3193a`，单 provider |
| Desktop 多样本 | 2/10 strict，2/9 resolved | `EXP-20261203002824-abfd32` |
| Native 真实 smoke | **3/3 passed**，四项均 100 | `CODE-01@3`、`DOC-01@2`、`CAL-02@1`；单次样本 |
| 交付验收 | **2/2 passed** | 桌面 Markdown 220 bytes；订单 CSV 6 行清洗后保留 2 行 |
| Harbor pilot | **8/10 official-flow**；条件复跑 2/2，compatibility aggregate 10/10 | Harbor 0.27；两个 official 失败为 verifier 网络错误 |
| Codex 参考 | **兼容子集 5/5 reward 1、0 exceptions** | 官方流程参考因 NVM 下载超时未计分 |

## 6. 负结果

1. **正式矩阵压缩 120/120 未触发。** 辅助 v2 已证实压缩可以真实发生，但正式矩阵仍为 0；任何“压缩省 token”的因果表述都不成立。
2. **judge 不稳定。** 258 条 judge 中 28 条整批 0 通过；历史 `judge-unavailable` 51 次、`judge-retry` 88 次（复核原因分布）。这不是模型能力，是评测基础设施噪音。
3. **产物全丢。** 327/327 历史 `output_dir` 不存在。保留策略从新 run 才开始生效；旧数据不能做 failure taxonomy。
4. **Docker 首次真跑失败。** 宿主 `PATH` 泄漏进容器导致 entrypoint 127；合同测试发现不了，真实容器才发现。修复后 Windows 2/2。
5. **Linux CI 又暴露 uid 错配。** 容器默认 `node` 用户（uid 1000）写 runner 用户的 0700 临时工作区被拒，容器退出码仍是 0；改为 POSIX 宿主上传 `--user <uid>:<gid>` 后 Linux CI 2/2。两个失败都说明合同测试替代不了真实容器。
6. **Windows shell 清理存在时序竞态。** 原实现先调用 `taskkill /T /F`，再异步枚举后代，清理返回后可能留下刚创建的子进程。改为先同步快照并自下而上终止已捕获后代，再调用 `taskkill /T /F`；隔离测试连续 3 次通过，主套随后全绿。

## 7. 限制

- 真实矩阵只覆盖一个网关（`amr-link.open-design.ai`）、一个模型（`deepseek-v4.1-flash`）、一台 Windows 宿主 + Docker；不能外推为模型排名。
- 120 次运行有 24 次 `needs_review`，86 passed、10 failed；客观分与严格 `passed` 分列，不能把抽样当失败或当通过。
- 30 条人评样本均有产物且 Judge 为 30/30，但作者与独立评审决策均为 0/30，κ 不可计算；独立评审人未指定。
- Docker 已在 Windows Docker Desktop 与 GitHub Actions `ubuntu-latest` 原生 Docker 复验（2/2，run 46416106003）；2026-12-02 又用本地构建并校验 SHA-256 的 Node 22 镜像完成 2/2。官方 `node:22-bookworm-slim` 因 Docker Hub 连接超时未能拉取；云主机内核不允许嵌套容器（`unshare: operation not permitted`），未在云主机复现。
- Hearth official-flow 10 题 pilot 为 8/10、0 exceptions；两个失败来自 verifier 依赖安装网络错误。条件兼容复跑为 2/2，只能合并表述为 10/10 compatibility aggregate，不能冒充官方原样全量分数。
- Codex 参考官方流程因 Harbor 安装 NVM 时访问 `raw.githubusercontent.com` 超时失败。兼容子集 5/5 reward 1、0 exceptions；`fix-git` 首个兼容 trial 因缺少 pytest 被排除后，使用保留官方 MD5 断言的本地 verifier 补跑通过。
- 历史 v1 30 题是单次、自建、小样本，不引用为通过率。
- Native 历史 smoke 为 3/3，但同 provider 三题三重复只有 3/9 strict pass。当前仍无第二个 provider、跨模型和人工复核，九样本不能外推为总体通过率。
- 桌面 Markdown 与订单 CSV 各完成一次真实交付，订单结果只覆盖本次 6 行输入和指定列，不代表任意桌面应用控制或任意 CSV 清洗。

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
- **外部效度：** 71 道题是自建题，不能替代 Terminal-Bench/SWE-bench；pilot 必须标 subset。本轮 120 次真实矩阵只证明自建题上的机制表现。
- **统计效度：** 120 次执行已完成，但每个变体只有 10 题 × 3 次；`needs_review` 不计入 strict pass，配对 bootstrap 只覆盖双侧 resolved 的样本。正负结论都只在本矩阵口径内成立。
- **结论效度：** 所有“未执行”都留在表里；不用 0 代替缺失，不用旧数据倒推新成本。正式 120 次矩阵继续冻结，eval 级 unknown 已由 3/3 恢复运行证明。2026-12-03 已补齐两条 600–900 秒真实轨迹，并完成 6 对受控压缩实验，但压缩没有证明 token 或通过率收益。

## 10. 下一步

1. 当前代码 120 矩阵已完成（4 变体 × 10 题 × 3 次，$0.642507）；按 RQ 负结果决定是否保留 `ledger-off` / `tools-deferred` 的默认配置，不再盲目加跑同一矩阵。
2. Terminal-Bench 已有 Hearth official-flow 8/10、compatibility aggregate 10/10 与 Codex 兼容参考 5/5；剩余是更大机器上的 official 89 题 ×1 / ×5 和官方原样 Codex reference。
3. 由作者和独立评审分别完成 30 条盲评，再运行 `eval:human:score` 写 κ 与 false pass；当前 30/30 产物与 Judge 已齐，但仍为 author 0/30、independent 0/30。
4. 600–900 秒轨迹和受控压缩实验已完成。压缩输入与成本区间跨 0，strict pass 仍为 0/6，后续需要扩大样本并预注册更接近实际任务长度的收益指标。
5. 在 Linux CI runner 上复现 Docker 验收已完成（run 46416106003）；云主机内核禁止 `unshare`，保留为已知限制。
6. Native 同 provider 多样本和桌面 Markdown/CSV 结构、失败与恢复测试已完成。后续条件为第二个 provider、跨模型重复和人工复核。
