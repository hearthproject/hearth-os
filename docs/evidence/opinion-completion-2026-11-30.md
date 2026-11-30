# 意见综合补强 · 完成审计（2026-11-30）

范围：`D:\App\hearth-os`（`main` @ `1d0d5ead`）与 `D:\App\hearth-eval`（`main` @ `8770624`）。所有改动均在 `main` 上，一个改动一个 commit；没有创建 feature branch。

状态图例：**done** 有代码/测试/证据；**partial** 机制与证据链已闭环，但真实模型数据未跑；**blocked** 需要仓库外身份、独立评审或模型 key，不能由 AI 代替完成。

## G1 交付卫生与 CI

**done。** 本地门禁全部 exit 0：`version:check`、`docs:constants:check`、`lint:filesize`、`knip`、`typecheck`、`npm test`、`test:web`、`test:merge`。`npm test` 不再吞掉 unhandled error；慢速 merge 套件独立配置，真实 git clone/commit 不再拖垮主套。

CI 连续 3 次 success：

- `6c257281` — [46416106003](https://github.com/hearthproject/hearth-os/actions/runs/46416106003)
- `04266b15` — [46417969067](https://github.com/hearthproject/hearth-os/actions/runs/46417969067)
- `8d0005a9` — [46418634087](https://github.com/hearthproject/hearth-os/actions/runs/46418634087)
- 其后 `1d0d5ead` — [46419303402](https://github.com/hearthproject/hearth-os/actions/runs/46419303402) 仍为 success

证据见 `docs/evidence/ci-2026-11-30.md`。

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

**partial。** 已新增 10 道 LONG 题（30–60 步、`timeoutMs=900000`、`requireNoErrors:false`、trace `maxSteps=60`），每道至少 1 个 command grader；catalog 校验 0 issues。`command-grader` 的 workspace containment 已改为 `path.relative` + realpath，Windows 上 `..\` 不能越界。native/OS 步数上限统一为 120，60 步题不会被 40 静默截断。

**blocked：** 真实 30–60 步轨迹、>600s 墙钟、崩溃注入下的 unknown 产出需要模型 key；当前只有 case 结构、golden 命令评分与长稳测试。

## G5 机制消融

**partial。** 4 个变体已注册并可由 `variantById` 解析：`baseline`、`ledger-off`（`ledgerMode:"off"` 已接到 `run-attempt`）、`long-horizon`（`maxTurns=80` / `maxToolCalls=400`）、`context-compact`。`ablation:plan` 输出 4 变体 × 10 题 × 3 次 = 120 runs，计划文件在 `docs/reports/ablation-plan.json`。

**blocked：** 120 次真实执行 0 次完成（无 key）；`ablation.md` 的分数列保持空，不以 0 代替；没有负结果可引用。

## G6 外部可比

**partial。** Docker 真实容器验收完成：Windows Docker Desktop 2/2，GitHub Actions Linux 原生 Docker 2/2（run [46416106003](https://github.com/hearthproject/hearth-os/actions/runs/46416106003)）。过程中修了两个只有真容器才暴露的问题：宿主 `PATH` 泄漏、POSIX uid 与 0700 bind source 错配。记录见 `docs/reports/docker-pilot.md`。

**blocked：** Harbor 10 题 pilot 与 5 题参考基线未跑（无模型 key / 数据集）；云主机内核禁止嵌套容器（`unshare: operation not permitted`），改由 Linux CI runner 复验。

## G7 叙事与可复现包

**partial。**

- README 6.5KB，首屏为三个数字 + 一条命令 + 架构图；能力矩阵在 docs。
- 8 分钟离线演示 `npm run demo:8min` 实跑 PASS，31.3s，含真实 SIGKILL 恢复；记录在 `docs/demo/eight-minute-last-run.md`。
- 技术报告 `docs/reports/technical-report.md` 覆盖 RQ1–RQ4、负结果、限制与复现。
- `@hearth/agent-runtime` 0.9.0 `npm pack` 后在干净临时项目安装成功，`createBuiltinTools()` 返回 38 个工具；示例在 `packages/agent-runtime/examples/minimal.mjs`。
- 3 个外部 issue/PR **blocked**：需要用户 GitHub 身份、目标仓库判断与对外表述，未代提。

## 不能声称的结论

- 不报通过率、不报 judge-human κ、不报消融收益、不报 $/task 真实值。
- 不把 fixture、fake model、单元测试当成模型能力分数。
- 120 次消融、Harbor pilot、≥30 条人评仍是下一阶段的真实执行项；本轮只把它们做到“可执行、可审计、缺数据时诚实留空”。
