# Case 编写指南（OS 侧）

本仓的 benchmark case 以合成 fixture 为主，真实 case 需人工确认 provenance。编写与评审规则：

1. case 必须有唯一 `id`、family、输入、期望产物与至少一条确定性检查。
2. 真实模型跑分必须显式标注 `provenance.label = real`，并附模型、日期、预算与原始报告路径；缺一项即视为 synthetic。
3. 不得把 synthetic 结果填进真实榜单，也不得用 fixture 结果冒充模型能力。
4. 期望产物必须可复算：命令、文件或 grader 输出三者至少其一。
5. 新增 case 先在本地通过 `npm test` 与相关 fixture，再提交；提交信息英文，说明 case 目的与证据位置。

跨仓评测 catalog 与 leaderboard 规则见 `hearth-eval` 的 `docs/guide/leaderboard-submission.md`。
