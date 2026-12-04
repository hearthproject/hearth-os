---
title: '意见综合补强：完成审计（2026-12-03）'
status: archived
---

# 意见综合补强：完成审计（2026-12-03）

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

范围：`D:\App\hearth-os` 与 `D:\App\hearth-eval` 的 `main`。最初审计快照为 2026-11-30，本页在 2026-12-03 按当前代码、真实运行结果、脱敏证据归档和剩余条件更新。正式 2026-12-02 的 120-run 矩阵保持冻结，本轮新实验使用独立 Experiment ID。

状态说明：**done** 有代码、测试和可回看证据；**partial** 只完成一部分；**blocked** 受人工身份、独立评审、外部发布或本地-only 限制。

## 结论

- 2026-12-02 正式 120-run 矩阵保持冻结，四个实验 ID、逐 run 结果和证据归档未改写。
- 2026-12-03 完成两条真实 `LONG-STRESS-01` 计算轨迹，分别 746,424 ms 和 748,184 ms。四个 scrypt 阶段共 1,600 轮，objective 与 judge 均为 100，状态为 `needs_review`，不计 strict pass。
- Native 同 provider 三题三重复为 **3 passed / 4 failed / 2 needs_review**，strict 3/9、resolved 3/7。历史 3/3 smoke 不再被当成总体通过率。
- Desktop 五题两重复为 **2 passed / 7 failed / 1 needs_review**，strict 2/10、resolved 2/9。Markdown/CSV 列结构、缺列、坏引号、失败修复、重复交付和重启恢复测试已经补齐。
- 受控压缩 6 对实验产生 28 vs 33 次真实压缩。输入差 -19,388（95% CI -52,854 到 +5,662），成本差 -$0.001856（-$0.011690 到 +$0.004354），strict-pass difference 为 0。压缩收益仍未证明。
- 诊断 Agent 预注册 6 个已知根因样本，5 个有效。原始 primary-cause accuracy 为 4/5，误诊率 1/5，漏诊率 0，证据引用 25/25，人工 clean rerun 修正 1/1。`DIAG-KNOWN-06` 的标签修订理由和两种口径均保留。
- 官方 Terminal-Bench 2.1 Codex 五题为 5/5 infrastructure error、0 valid reward，分类为 `blocked_by_external_service`。
- Terminal-Bench official `89×1` 与 `89×5` 均为 `not_feasible_on_this_machine`。
- 作者与独立评审仍为 0/30，judge-human κ 和 false pass/fail 不能计算。正式 registry 发布和外部 issue/PR 仍等待明确授权。

## G1：交付卫生与 CI

**本地门禁已完成，远端验收按最终 SHA 执行。** 两边都覆盖版本/常量/文件大小、knip、typecheck、主测试、Web 测试、lint、文档构建和 `git diff --check`。`hearth-eval` 另运行 scenarios typecheck、holdout、CLI validate、pack、artifact audit、测试与构建。`hearth-os` 另运行 merge、sandbox、longrun 和 release audit。

最终提交推送后，两个仓库都对同一最终 SHA 要求连续三次 GitHub Actions success。报告不预写不存在的 run 链接，最终交付记录列出三个可打开的成功 run。`npm run lint` 可以保留 warning，但必须 exit 0。剩余 warning 已逐文件检查，没有机械删除导致构建破坏。

2026-12-03 复核：`biome lint` 为 2,106 → 2,101 条 warning，只应用了 5 条安全的 `useConst` 修复；剩余为 405 条 unused variables、1,694 条 unused imports 和 2 条 unused suppressions，lint exit 0。没有批量删除可能携带副作用的 import 或 variable；清零需要逐文件副作用审查，当前不把 warning 数量本身当作验收失败。

## G2：证据留存与成本账本

**done（新 run 范围）。** 正式 120-run 与 2026-12-03 新 run 都保留 manifest、trace、grader、stdout、stderr 或对应脱敏导出。token 字段包含 cached/reasoning，时间分段与 unresolved 分列。

新归档位于 `hearth-eval/docs/evidence/archives/`。正式七个归档的 2,430 条内部 SHA-256 全部匹配。2026-12-03 六个新 ZIP 的 321 条内部哈希全部匹配，缺失、错配和非法行均为 0，敏感模式扫描 0 命中。长程归档的 usage/cost 从真实 artifact manifest 读取，缺失值不按 0 聚合。

Desktop 的实验 API 摘要为 `$0.08`，十条 manifest 精确合计为 `$0.075783`。报告保留两者并采用逐 run 合计。Native 的 Harbor cost 为 null，使用 `pricing:deepseek-v4.1-flash` 计算并标注派生成本 `$0.0200007`。

## G3：评测口径与人工校准

**blocked_by_human。** 三套 passRate 口径已统一为 resolved 分母，单测覆盖 3 passed / 2 failed / 5 blocked → 60%。30 条人工评审包均有产物，Judge 完成 30/30，作者与独立评审各 0/30。数据库 `human_reviews=0`。

因此 reviewer κ、judge-human κ、false pass 与 false fail 仍不可计算。必须由作者和一位独立评审分别完成盲评。不能由同一个 Agent 伪造两位人类评审。

2026-12-03 已补齐人工评审工具链：`hearth-eval` 提供离线盲评表单 `docs/public/tools/human-review.html`（键盘判定、断点续打、导出 JSONL）、`npm run eval:human:verify` 队列检查（30/30 产物、队列空白、judge 泄漏 0）和 Edge headless 端到端校验（30 条判定与导出通过）。工具不能替代真人标签，`author=0/30`、`independent=0/30` 的状态不变。

## G4：长程任务、command grader 与恢复

**done。** 18 道长程 case 已建立，`long-horizon` 变体将 maxTurns 放宽到 80、maxToolCalls 放宽到 400。冻结的 120-run 矩阵完成 120 次真实运行，command grader 在 10 道机制题上真实执行。

2026-12-03 新增两条 600–900 秒终态轨迹：

| Experiment ID | Run ID | Task duration | 四阶段计算 | Trace | 状态 |
| --- | --- | ---: | ---: | --- | --- |
| `EXP-20261202141110-43c264` | `13fd997f-da62-4174-824c-af1ee635d3f2` | 746,424 ms | 692,830 ms | 17 steps / 19 tool calls | needs_review，objective/judge 100 |
| `EXP-20261203000732-1e922c` | `c6a1973e-a278-4303-ad31-f0751ffe4087` | 748,184 ms | 704,957 ms | 21 steps / 27 tool calls | needs_review，objective/judge 100 |

恢复实验 `EXP-20261202095736-e6a1da` 的 3/3 运行均以 `unknown` 终态结束，账本保留 `dispatched`，运行级评分留空。8 个不同故障注入边界、18 项长跑矩阵和真实 SIGKILL 演示继续成立。

## G5：机制消融与压缩收益

**执行与统计完成，结论为混合且含负结果。** 正式矩阵保持原样：

| 变体 | 实验 ID | passed | failed | needs_review | objective ≥80 |
| --- | --- | ---: | ---: | ---: | ---: |
| baseline | `EXP-20261202061911-c38199` | 19 | 3 | 8 | 27/30 |
| ledger-off | `EXP-20261202061911-841f09` | 25 | 1 | 4 | 29/30 |
| tools-deferred | `EXP-20261202061911-08912f` | 19 | 5 | 6 | 25/30 |
| context-compact | `EXP-20261202061911-3b12aa` | 23 | 1 | 6 | 29/30 |

RQ1 重复副作用率为 3.9% vs 4.7%，配对差 +0.9 pp，95% CI -1.7 到 +3.9 pp，收益不确定。RQ2 输入 token 59,278 vs 43,125，配对差 +16,154（+5,812 到 +26,944），通过率差 -11.8 pp（-29.4 到 0.0），为明确负结果。

RQ3 的冻结矩阵真实压缩仍为 0。2026-12-03 独立受控实验 `EXP-20261203003700-031f0d` 与 `EXP-20261203004507-c70c43` 使用同两题、三次重复和相同触发条件，实际压缩 28 vs 33 次。输入差 -19,388（-52,854 到 +5,662），成本差 -$0.001856（-$0.011690 到 +$0.004354），两侧 strict pass 均 0。压缩收益未得到证明。

## G6：外部可比

**mixed。** Hearth Terminal-Bench 10 题 official-flow 为 8/10、0 exceptions，两个失败来自 verifier 依赖安装网络错误。条件兼容复跑 2/2，形成 10/10 compatibility aggregate，不是官方原样 10/10。

Codex 兼容子集为 5/5 unique tasks reward 1、0 exceptions。2026-12-03 的官方原样 Codex 五题 `EXP-20261203-TB21-CODEX5-01` 在 Harbor job `86049ea0-da75-4b95-833d-12c4459dc3d3` 中留下五个 infrastructure error。三条为 360 秒 Agent setup timeout，一条 apt 502，一条 apt 网络连接错误，共 8 次 retry event。valid reward、token、成本与 pass rate 均不可用，分类为 `blocked_by_external_service`。

官方 89 个镜像 metadata 已测得，压缩总量 20.968 GB，五题校准的保守解压投影 76.999 GB，测量时 D 盘剩余 34.05 GB。agent timeout 上限合计 42.208 小时，verifier timeout 上限合计 41.433 小时。`89×1` 与 `89×5` 均为 `not_feasible_on_this_machine`。

## G7：叙事与可复现包

**partial。** README、能力矩阵、技术报告、8 分钟演示、长程与桌面续测、Docker pilot、真实矩阵证据和 runtime pack/install 已具备。脱敏证据归档可在仓库中打开和核验，但不代表全部原始 trace、二进制、数据库和未脱敏日志都已提交。

三个外部 issue/PR 仍为 0/3，正式 registry 发布没有执行。这些需要用户明确授权。runtime 包已有本地 pack/install 验收，但没有正式 registry 发布。

## Definition of Done 对照

| 原始验收项 | 状态 | 证据 / 剩余项 |
| --- | --- | --- |
| version、constants、filesize、knip、typecheck、test、web 本地通过 | done | 最终门禁命令与结果随交付确认 |
| 当前提交 CI 连续 3 次 success | final-SHA gate | 推送后对同一 SHA 取得三个 distinct success |
| 新 run 的 5 个证据文件齐全 | done | 正式矩阵 120/120，新实验另有脱敏 artifact 归档 |
| cached/reasoning token | done | 正式矩阵 4,887,168 cached / 56,061 reasoning |
| 真实单价与 USD 成本 | done with provenance | 正式矩阵 $0.642507，Native 派生 $0.0200007，Desktop 逐 run $0.075783 |
| queued/task/graded 时间分段 | done | run schema 与 artifact manifest |
| passRate resolved 单测 | done | 3/2/5 blocked → 60% |
| human_reviews ≥30 且 κ/false pass 入报告 | blocked_by_human | author 0/30、independent 0/30 |
| 18 道长程题与 command grader | done | catalog v2，120-run 矩阵 10 道机制题 |
| 4×10×3 正式矩阵 | done | 120/120，保持冻结 |
| 4 行消融 + paired bootstrap + 负结果 | done | RQ1 不确定、RQ2 负结果、RQ3 正式矩阵无触发 |
| 8 崩溃注入边界 / 重副作用 0 | done（故障注入） | 8/8 加真实 SIGKILL 演示 |
| 3 道恢复题产生真实 unknown | done | `EXP-20261202095736-e6a1da`：3/3 unknown |
| ≥2 条 600–900 秒真实终态轨迹 | done | 746,424 ms 与 748,184 ms，均为 needs_review |
| 真实 Native provider 评测 | done, 多样本 | 历史 smoke 3/3，新增 strict 3/9、resolved 3/7 |
| 桌面 Markdown / 订单 CSV 验收 | done | 真实交付加确定性结构、坏输入、重复交付与恢复 |
| 受控压缩收益 | done, no benefit proven | 6 对，输入与成本 CI 跨 0，strict 0/6 |
| 已知根因诊断 | done, smoke sample | 5/5 coverage of valid subset，原始 accuracy 4/5，证据引用 25/25 |
| 真实 docker run | done（本地与 CI） | Windows 2/2，Linux CI run 46416106003 |
| Hearth 10 题 pilot | done（official 8/10） | 两个网络基础设施失败 |
| Codex 5 题参考基线 | compatibility done, official blocked | 兼容 5/5，官方五题 0 valid reward |
| official 89×1 / ×5 | not_feasible_on_this_machine | 保守解压投影 76.999GB，剩余 34.05GB |
| 8 分钟 kill -9 离线演示 | done | 真实 SIGKILL 已验证 |
| 技术报告 | done | 本审计与 2026-12-03 续测摘要已更新 |
| runtime 可安装 | done（本地） | tarball pack/install 成功 |
| 正式 registry 发布 | blocked_by_human | 需要明确授权 |
| 3 个外部 issue/PR | blocked_by_human | 0/3，需要明确授权 |
| 脱敏证据归档 | done | 七个旧归档加六个新归档，独立解压哈希验证 |

## 仍未完成与需要条件

- **blocked_by_human:** 作者评审 0/30、独立评审 0/30、reviewer κ、judge-human κ、false pass/fail、正式 registry 发布、三个外部 issue/PR。
- **registry readiness:** `@hearth/agent-runtime@0.9.0` 为 public 包，`npm pack --dry-run` 产出 5 files、359.8 kB tarball（shasum `675028d4826339bf6b6927944f236fcdfba31666`）；`npm view` 返回 404，说明尚未发布。npm CLI 当前未登录（ENEEDAUTH），发布仍需用户登录并确认 `@hearth` scope 权限。
- **blocked_by_external_service:** 官方 Codex 五题受 Harbor 安装 timeout 与 apt 网络失败阻断，不能形成模型分数。
- **not_feasible_on_this_machine:** Terminal-Bench official 89×1、89×5。
- Native 仍缺第二个 provider、跨模型重复和人工复核。
- Desktop 已有五题两重复和确定性故障/恢复测试，仍缺更广应用矩阵与人工复核。
- 诊断 Agent 只有 5 个有效已知根因样本，不足以形成总体准确率区间。
- 最终提交的两个仓库必须有干净工作区、`main...origin/main` 和同一 SHA 的三次 CI success。

## 现在可以引用的表述

- “2026-12-02 正式 120-run 矩阵完成，86 passed、10 failed、24 needs_review。”
- “RQ1 未证明账本收益，RQ2 是明确负结果，RQ3 的正式矩阵未真实触发压缩。”
- “2026-12-03 完成两条 600–900 秒真实计算轨迹，均为 needs_review，objective 与 judge 100。”
- “受控压缩 6 对未证明 token 或成功率收益，输入与成本区间跨 0，strict pass 均为 0。”
- “Native 同 provider 三题三重复为 3/9 strict pass、3/7 resolved pass。”
- “诊断 Agent 在 5 个有效已知根因样本上原始 accuracy 4/5，证据引用 25/25。”
- “Hearth Terminal-Bench official-flow pilot 8/10，条件兼容汇总 10/10，后者不是官方原样全量分数。”
- “Codex 兼容子集 5/5，官方原样五题尝试被外部基础设施错误阻断。”
- “六个 2026-12-03 脱敏证据 ZIP 已独立解压核验，321 条内部哈希匹配。”

## 不能引用的表述

- 不能写“意见综合定义的所有验收项已完成”或“评测闭环”。
- 不能写“账本把重复副作用降到 0”或“压缩省了 token/提高了成功率”。
- 不能写“Hearth 官方 Terminal-Bench 10/10”。
- 不能写“官方 Codex 五题为 0/5 模型失败”，因为五个 trial 没有进入 agent execution 或 verifier。
- 不能写“judge-human κ 已校准”或汇报 false pass/fail。
- 不能写“Native 3/9 是模型总体通过率”或“已做跨 provider”。
- 不能写“original evidence 全部已提交”。只能写“脱敏证据归档已提交并可核验”。
- 不能写“已发布 registry / 已提交 3 个外部 PR”。

