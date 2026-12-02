# 意见综合补强 · 完成审计（2026-12-02 更新）

范围：`D:\App\hearth-os` 与 `D:\App\hearth-eval` 的本地 `main`。最初审计快照为 2026-11-30，本页在 2026-12-02 按当前代码、真实运行结果和剩余门禁更新。`hearth-eval` 仍有既有未提交修改；本页按形成结论时的本地状态记录。

状态说明：**done** 有代码、测试和可回看证据；**partial** 只完成一部分；**blocked** 受人工身份、独立评审、外部发布或本地-only 限制。

## 结论

原始清单仍处于“**大部分工程与真实评测已完成，材料闭环未完全完成**”状态，不能按原文档的定义宣称“全部打勾、可以投”。

- 当前代码的 120 次正式消融矩阵已完成，替代 2026-12-01 历史矩阵。
- RQ1 账本收益不确定，RQ2 延迟工具目录是明确负结果，RQ3 压缩没有真实触发，稳定收益未证明。
- Hearth Terminal-Bench official-flow pilot 为 8/10；加上条件兼容复跑后只能写 10/10 compatibility aggregate。
- Codex 参考兼容子集为 5/5，但官方流程参考基线仍因网络基础设施失败而未完成。
- 人工评审、真实 >600 秒轨迹、外部 issue/PR 和当前提交 CI 三连绿仍未完成。eval 级 unknown 恢复已完成。
- 诊断 Agent 已有一次 `deepseek-v4.1-flash` 真实报告（`771ee04b-*`），能区分预算门禁失败与待验证的 Agent 退化；单次运行不提供诊断准确率或复跑统计。
- 真实 Native 评测的 `CODE-01@3`、`DOC-01@2`、`CAL-02@1` 均以 passed/100 严格通过。桌面 Markdown 与订单 CSV 两项交付验收均 passed，桌面文件哈希与 CSV 清洗结果已独立回读。

## G1：交付卫生与 CI

**partial。** 本地门禁已覆盖 `version:check`、`docs:constants:check`、`lint:filesize`、`knip`、`typecheck`、主测试、Web、sandbox、merge、文档构建、artifact audit 和 pack check。2026-12-02 当前工作区的门禁结果为：Hearth OS 主测试 1,422 passed / 18 skipped、Web 9 passed、sandbox 13 passed、merge 5 passed、longrun 18 passed；Hearth Eval 主测试 329 passed、Web 3 passed；两边 typecheck、docs build、knip、lint 均为 exit 0，holdout check、artifact audit、pack check 与 release audit 也通过。本轮只修改两个仓库的本地 `main`，未执行 commit、push 或外部发布。因此当前工作区对应的远端 CI 仍未验证。

原始重复声明、死导出、测试超时和跨仓 knip 问题已经修复。收尾还修复了 Windows shell 会话树的清理顺序：先枚举并自下而上终止已捕获的后代，再调用 `taskkill /T /F`，避免清理结束后新子进程残留。剩余验收是当前提交的连续 3 次 CI success。`npm run lint` 当前 exit 0，但仍有 2,106 条 warning，主要是未使用 import/变量；这些未在缺少逐文件副作用审查时批量删除。

## G2：证据留存与成本账本

**done（新 run 范围）。** 当前矩阵 120/120 均有 `manifest.json`、`trace.json`、`graders.json`、`stdout.log`、`stderr.log`。token 字段包含 cached/reasoning，价格快照可算真实 USD，时间戳区分 queued/task/graded，resolved 通过率与 unresolved 单独计数。

正式矩阵总用量为 5,972,460 input / 4,887,168 cached input / 239,661 output / 56,061 reasoning，精确成本 $0.642507，定价覆盖 119/120。历史 327 条丢失产物无法补回，这是历史限制，不影响新 run 验收。

## G3：评测口径与人工校准

**partial。** 三套 passRate 口径已统一为 resolved 分母，单测覆盖 3 passed / 2 failed / 5 blocked → 60%。30 条人工评审包均有产物，Judge 完成 30/30，作者与独立评审各 0/30。数据库 `human_reviews=0`。

因此 reviewer κ、judge-human κ、false pass、false fail 仍不可计算。必须由作者和 1 位独立评审完成盲评后才能关闭本项。

## G4：长程任务、command grader 与恢复

**done（本项要求）。** 17 道长程 case 已建立；`long-horizon` 变体将 `maxTurns` 放宽到 80、`maxToolCalls` 放宽到 400；当前矩阵完成 120 runs，command grader 在消融矩阵 10 道题上真实执行；最大 trace steps 为 28，最大 tool calls 为 29，最大 task duration 为 251,989 ms。恢复实验 `EXP-20261202095736-e6a1da` 的 3/3 运行均以 `unknown` 终态结束，账本保留 `dispatched`，运行级评分留空，实验进入 `needs_review`。

未完成：

- 没有至少 2 条真实执行超过 600 秒的终态轨迹。

- 8 个不同故障注入边界 / 0 重复副作用已在运行时账本测试、18 项长跑矩阵和真实 SIGKILL 演示中成立；3 道 eval 级恢复题现已产生真实 `unknown`。

## G5：机制消融

**done（执行与统计），结论为混合且含负结果。** 4 变体 × 10 题 × 3 次 = 120/120，当前实验 ID 和状态已固定：

| 变体 | 实验 ID | passed | failed | needs_review | objective ≥80 |
| --- | --- | ---: | ---: | ---: | ---: |
| baseline | `EXP-20261202061911-c38199` | 19 | 3 | 8 | 27/30 |
| ledger-off | `EXP-20261202061911-841f09` | 25 | 1 | 4 | 29/30 |
| tools-deferred | `EXP-20261202061911-08912f` | 19 | 5 | 6 | 25/30 |
| context-compact | `EXP-20261202061911-3b12aa` | 23 | 1 | 6 | 29/30 |

RQ1：重复副作用率 3.9% vs 4.7%，配对差 +0.9 pp，95% CI -1.7 到 +3.9 pp，收益不确定。

RQ2：输入 token 59,278 vs 43,125，配对差 +16,154（+5,812 到 +26,944）；通过率差 -11.8 pp（-29.4 到 0.0），是明确负结果。

RQ3：正式矩阵真实压缩 0 次，输入差 -2,526（-11,822 到 +6,130）。正向点估计不能归因于压缩，稳定收益未证明。独立 v2 辅助实验已产生 3 次和 5 次真实压缩，证明触发链有效，但仍未测量节流收益。

## G6：外部可比

**partial。** Docker provider 真实容器验收 2/2（本地构建并用官方 SHA-256 校验的 Node 22 镜像）；`node:22-bookworm-slim` 于 2026-12-02 重试仍因 Docker Hub 连接超时未拉取；Hearth Terminal-Bench 10 题 official-flow pilot 为 8/10、0 exceptions。两个失败是 verifier 依赖安装网络错误。条件兼容复跑 2/2，形成清楚的 compatibility aggregate 10/10。

Codex 参考基线官方流程失败于 Harbor 安装 NVM 时访问 `raw.githubusercontent.com` 超时，不能计分。最终兼容子集为 5/5 unique tasks reward 1、0 exceptions；任务为 fix-code-vulnerability、fix-git、git-leak-recovery、git-multibranch、log-summary-date-ranges。该结果仍是本地兼容 baseline。

未完成：official 89 题 ×1 / ×5、官方原样 Codex 5 题 reference，以及完整 10 题 official-flow 10/10。

## G7：叙事与可复现包

**partial。** README、能力矩阵、技术报告、8 分钟离线演示、Docker pilot、真实矩阵证据和 runtime pack/install 已具备。`@hearth/agent-runtime` 可本地 pack 并在干净项目安装。

未完成：

- 3 个真实外部 issue/PR 为 0/3；本地-only 要求不允许进行对外发布。
- 正式 registry 发布没有发生，目前只有本地 pack/install 验收。
- 用户补充的环境分层图已保存为 `docs/public/evidence/host-agent-environment-map.png`，并接入技术报告。它描述主机、Agent、工具与本地/云上系统的边界，不替代 Hearth 内部架构图。

## Definition of Done 对照

| 原始验收项 | 状态 | 证据 / 剩余项 |
| --- | --- | --- |
| version、constants、filesize、knip、typecheck、test、web 本地通过 | done | 最终门禁见本轮验证记录 |
| 当前提交 CI 连续 3 次 success | pending | 本地-only 约束下未 push，无法验证远端 CI |
| 新 run 的 5 个证据文件齐全 | done | 当前矩阵 120/120 |
| cached/reasoning token | done | 4,887,168 cached / 56,061 reasoning |
| 真实单价与 USD 成本 | done | $0.642507，119/120 定价覆盖 |
| queued/task/graded 时间分段 | done | run schema 与证据字段 |
| passRate resolved 单测 | done | 3/2/5 blocked → 60% |
| human_reviews ≥30 且 κ/false pass 入报告 | blocked | author 0/30、independent 0/30 |
| 10 道 LONG case | done | catalog v2 共 17 道长程题 |
| 4×10×3 正式矩阵 | done | 120/120 |
| 4 行消融 + paired bootstrap + 负结果 | done | RQ1 不确定、RQ2 负结果、RQ3 无触发 |
| 8 崩溃注入边界 / 重副作用 0 | done（故障注入） | 8/8 通过：prepare、dispatch 前/后、工具执行中、settle 前/后、checkpoint、cleanup；另有真实 SIGKILL 演示 |
| 3 道恢复题产生真实 unknown | done | `EXP-20261202095736-e6a1da`：3/3 unknown，3/3 operation.unknown，3/3 dispatched 账本事实 |
| ≥2 条 >600s 真实执行轨迹 | blocked | 当前最大 251,989 ms |
| command grader 至少 3 题真实生效 | done | 矩阵 10 道题执行 |
| 真实 Native provider 评测 | done（3 个 smoke case） | `CODE-01@3`、`DOC-01@2`、`CAL-02@1` 均 passed/100；见 `D:\App\hearth-eval\docs\evidence\native-evaluation-2026-12-02.md` |
| 桌面 Markdown / 订单 CSV 交付验收 | done（各 1 次） | 两项均 passed，文件哈希与清洗结果见 `D:\App\hearth-eval\docs\evidence\delivery-acceptance-2026-12-02.md` |
| 真实 docker run | done（本地镜像） | 2/2；官方 `node:22-bookworm-slim` 拉取仍超时 |
| Hearth 10 题 pilot | done（official 8/10） | 2 个网络基础设施失败 |
| Codex 5 题参考基线 | partial | 兼容子集 5/5；官方原样未完成 |
| results 六个数与失败分类 | partial | 已记录成功、区间、时延、token、成本边界和失败；Harbor cost 仍为 null |
| 8 分钟 kill -9 离线演示 | done | 31.3s 离线演示，真实 SIGKILL 已验证 |
| 8–12 页技术报告 | done（内容需随本审计更新） | RQ1–RQ4、负结果、限制、复现 |
| runtime 可安装 | done（本地） | tarball pack/install 成功 |
| 正式 registry 发布 | blocked | 未 push/发布 |
| 3 个外部 issue/PR | blocked | 0/3，本地-only 限制 |
| 补充环境图 | done | 已保存到 `docs/public/evidence/host-agent-environment-map.png` 并接入技术报告 |
| 诊断 Agent 真实模型运行 | done（单次） | `771ee04b-*`：8 步、7 条证据、完整报告；无准确率统计 |

## 尚未执行的评测

- 作者和独立评审的人工决策仍为 0/30，`human_reviews=0`，因此 reviewer κ、judge-human κ、false pass、false fail 不能计算。
- 没有至少 2 条真实执行超过 600 秒的终态轨迹；当前最大值是 251,989 ms。
- 正式压缩矩阵没有真实压缩，v2 辅助实验证明 3 次和 5 次触发，但没有 token-saving 或成功率因果收益。
- Terminal-Bench 官方原样 89 题 ×1 / ×5 未运行；Hearth pilot 与 compatibility aggregate 不等于官方全量。
- Codex 官方原样 5 题 reference 未运行；5/5 是本地兼容子集。
- Native 只有 3 个单次 smoke case，尚无跨 provider、多样本通过率、稳定性区间与人工复核。
- 桌面 Markdown 与订单 CSV 各完成 1 次真实验收，尚未做不同应用、列结构、失败注入和重复交付的扩展覆盖。
- 诊断 Agent 只有单次真实报告，没有准确率、误诊率或复跑修正统计。
- 正式 registry 发布、3 个真实外部 issue/PR、当前提交 CI 连续 3 次 success 均未完成。
- 官方 `node:22-bookworm-slim` 仍受 Docker Hub 超时影响；云主机内核禁止 nested container。可选 Windows 本地镜像的 Docker 验收已完成 2/2。

## 现在可以引用的表述

- “当前代码完成 120/120 真实消融矩阵，86 passed、10 failed、24 needs_review。”
- “RQ1 未证明账本收益；RQ2 是明确负结果；RQ3 没有真实压缩触发，稳定因果收益未证明。”
- “Hearth Terminal-Bench official-flow pilot 8/10，条件兼容汇总 10/10，后者不是官方原样全量分数。”
- “Codex 参考兼容子集 5/5，官方流程参考基线仍受基础设施失败影响。”
- “真实 Native 的 CODE-01、DOC-01、CAL-02 三个 smoke case 均 100 分通过，不能外推为模型或产品的总体通过率。”
- “桌面 Markdown 与订单 CSV 交付验收均通过，当前证据各来自一次真实任务。”

## 不能引用的表述

- 不能写“意见综合定义的所有验收项已完成”或“评测闭环”。
- 不能写“账本把重复副作用降到 0”或“压缩省了 token”。
- 不能写“Hearth 官方 Terminal-Bench 10/10”。
- 不能写“judge-human κ 已校准”或汇报 false pass/fail。
- 不能写“当前提交 CI 三连绿”或“已发布 registry / 已提交 3 个外部 PR”。
