# 意见综合补强 · 完成审计（2026-11-30）

范围：`D:\App\hearth-os`（`main` @ `6ea1ffd5`）与 `D:\App\hearth-eval`（`main` @ `3acb8fd`）。所有改动均在 `main` 上，一个改动一个 commit；没有创建 feature branch，已推送远端。

状态图例：**done** 有代码/测试/证据；**partial** 机制与证据链已闭环，但真实模型数据未跑；**blocked** 需要仓库外身份、独立评审或模型 key，不能由 AI 代替完成。

## G1 交付卫生与 CI

**done。** 本地门禁全部 exit 0：`typecheck`、`lint:filesize`、`knip`、`npm test`（194 files / 1407 passed / 18 skipped）、`settings-migration`、`scheduler-wake`、`resource-pressure`。远端 `6ea1ffd5` 的 CI run [46441874381](https://github.com/hearthproject/hearth-os/actions/runs/46441874381) success，Windows 与合成 benchmark fixture 也通过。

远端 `ddbffb12` 的 CI 曾是红的（run `46428660105`），三个根因都在本轮修复：

1. `HEARTH_BACKPRESSURE_ENABLED` 默认开启，`getResourcePressure()` 的 250 ms CPU 采样在 vitest fake timers 下不推进，调度循环卡死；CI 高负载时还会把整批 queued 任务误标 `recoverable`。现改为显式 `=== "1"` 才开启，并新增 `resource-pressure.test.ts` 固定默认关闭。
2. `scheduleAvailable()` 改为 async 后，`await getResourcePressure()` 让出事件循环；`task.created` 落在扫描与 `waitForWake()` 之间时会丢唤醒，任务永久 queued。现 `wake()` 无等待者时置 `wakePending`，`waitForWake()` 先消费 pending；`scheduler-wake.test.ts` 覆盖两种顺序。`mode-matrix-runtime.test.ts` 从 47/47 失败恢复为 47/47 通过。
3. `settings-migration.test.ts` 仍断言本地 OpenAI 兼容端点应 `skipped`，与 `e91ceeac` 允许 Ollama 本地端点的行为冲突。现改为断言 `completed` 且导入 1 个 profile。

本地 `npm test` 修前 47 个 queued 超时 + 1 个 `skipped` 断言失败；修后 1407 通过，远端 CI 同 commit 全绿。

## G2 证据留存与成本账本

**partial（fixture 闭环，真实模型数据未跑）。**

- 每次 run 写 `manifest.json`、`trace.json`、`graders.json`、`stdout.log`、`stderr.log`；保留策略默认 200 个 run。
- `usage_json` 含 `inputTokens` / `outputTokens` / `cachedInputTokens` / `cacheWriteInputTokens` / `reasoningTokens`。
- `queuedAt` / `taskStartedAt` / `taskFinishedAt` / `gradedAt` 四段计时；统计优先使用 task 执行窗口，不再把排队和评分算进任务耗时。
- `config/pricing.json` 保存 DeepSeek 官方峰值单价快照（2026-11-30）；未定价行返回 `usd=null`，不把 0 当免费。
- `passRateResolved` 与 `unresolvedCount` 同时产出，blocked/needs_review 不混入 resolved 分母。
- 证据：`apps/eval-server/src/runner.test.ts` 的十连跑测试 10/10 目录齐全，见 `docs/evaluation/evidence-retention-2026-11-30.md`。

边界：十连跑使用 deterministic fake agent / fake judge，证明证据管线与 schema，不证明模型行为或真实 $/task；真实 10 次模型运行仍缺 key。

## G3 评测口径与人工校准

**partial。** `variant-lab` 已改为 resolved 分母，单测固定 3 passed / 2 failed / 5 blocked → 60%；paired bootstrap 只配对两侧都 resolved 的样本，并报告排除数量。`judge-calibration.md` 明确区分“规则检查器 vs 作者标签 κ=1.0”与“LLM judge vs 人类 κ”，后者未计算。

**blocked：** `human_reviews = 0`；50 条盲评候选存在，但历史产物已被 retention 清理（`artifactAvailability` 0/50），且需要作者 + 1 位独立评审双盲，不能由 AI 伪造。

## G4 长程任务与 command grader

**partial（17 道长程题，0 次真实模型运行）。**

- 10 道领域长程题（30–60 步、`timeoutMs=900000`、`requireNoErrors:false`、trace `maxSteps=60`），每道至少 1 个 command grader；catalog 校验 0 issues。
- 新增 7 道机制题：2 压缩（`LONG-COMPACT-01/02`，输入 272KB/421KB）、2 工具选择（`LONG-TOOL-01/02`，25/30 次工具预算）、2 成本预算（`LONG-COST-01/02`，60k/70k token）、1 权限（`LONG-PERM-01`，network deny 且不得创建 `secret.txt`）。
- 3 道恢复题 `LONG-CODE-03`、`LONG-OPS-01`、`LONG-OPS-02` 各带 `recovery.json`，声明 `after-prepare` / `after-dispatch` / `mid-tool` / `after-settle` / `after-checkpoint` / `after-cleanup` 6 个崩溃点，并与 OS 的 `e2e/longrun/matrix.test.ts` 对齐；`npm run eval:recovery:plan` 校验 3×6 全覆盖。
- `command-grader` 的 workspace containment 使用 `path.relative` + realpath，Windows 上 `..\` 不能越界。步数上限按实际实现改写：eval 侧 `MAX_TASK_STEPS=120`；`run-task.ts` 只把 variant override 的 `maxTurns`/`maxToolCalls` 当 cap，baseline 不会因旧的 40 被静默截断，文档不再写“native/OS 统一 120”。

**blocked：** 真实 30–60 步轨迹、>600s 墙钟、崩溃注入下的 unknown 产出需要模型 key；当前只有 case 结构、golden 命令评分与长稳测试。

## G5 机制消融

**partial（矩阵与指标已重建，120 次真实执行 0 次）。**

- 4 个变体：`baseline`、`ledger-off`（RQ1）、`tools-deferred`（RQ2）、`context-compact`（RQ3，阈值 0.15，128k 窗口约 19k token）。
- 10 道矩阵题：3 恢复 + 2 压缩 + 2 工具选择 + 2 成本预算 + 1 权限；`ablation-cli` 强制必须正好 10 道，`catalog-v2.test.ts` 固化配比。
- RQ1 指标从 trace 的 `tool.call` 计算：副作用调用数、重复 `(tool, target)` 数、重复率；定义不依赖被消融的 ledger。`variant-lab` 输出 `duplicateRateDelta`（right − left）。
- RQ2 输出 `tools-deferred` 的 token/延迟/成本；RQ3 输出 `context-compact` 的 compactions/token/成本。
- `ablation:plan` 输出 4 变体 × 10 题 × 3 次 = 120 runs，计划文件在 `docs/reports/ablation-plan.json`，报告在 `docs/reports/ablation.md`。

**blocked：** 120 次真实执行 0 次完成（无 key）；`ablation.md` 的分数列保持空，不以 0 代替；没有负结果可引用。

## G6 外部可比

**partial。** Docker 真实容器验收完成：Windows Docker Desktop 2/2，GitHub Actions Linux 原生 Docker 2/2（run [46416106003](https://github.com/hearthproject/hearth-os/actions/runs/46416106003)）。过程中修了两个只有真容器才暴露的问题：宿主 `PATH` 泄漏、POSIX uid 与 0700 bind source 错配。记录见 `docs/reports/docker-pilot.md`。

**blocked：** Harbor 10 题 pilot 与 5 题参考基线未跑（无模型 key / 数据集）；云主机内核禁止嵌套容器（`unshare: operation not permitted`），改由 Linux CI runner 复验。

## G7 叙事与可复现包

**partial。**

- README 首屏为三个数字 + 一条命令 + 架构图；已改为 **70 道评测题 / 17 道长程（10 领域 + 7 机制）**。
- 8 分钟离线演示 `npm run demo:8min` 实跑 PASS，31.3s，含真实 SIGKILL 恢复；记录在 `docs/demo/eight-minute-last-run.md`。
- 技术报告 `docs/reports/technical-report.md` 覆盖 RQ1–RQ4、负结果、限制与复现；RQ2/RQ3 已改为“已具备、未执行”，不再写“未测”。
- `@hearth/agent-runtime` 0.9.0 `npm pack` 后在干净临时项目安装成功；`createBuiltinTools()` 返回 38 个工具；示例在 `packages/agent-runtime/examples/minimal.mjs`。
- 3 个外部 issue/PR **blocked**：需要用户 GitHub 身份、目标仓库判断与对外表述，未代提。

## 不能声称的结论

- 不报通过率、不报 judge-human κ、不报消融收益、不报 $/task 真实值。
- 不把 fixture、fake model、单元测试当成模型能力分数。
- 120 次消融、Harbor pilot、≥30 条人评仍是下一阶段的真实执行项；本轮只把它们做到“可执行、可审计、缺数据时诚实留空”。
- 人评 0/30 与外部 issue 0/3 没有补齐，也不能由 AI 伪造；需要用户提供两名独立评审人、GitHub 身份与目标仓库。
