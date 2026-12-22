# Hearth OS 白盒场景

当前 24 个白盒场景（P0 14、P1 10，默认 72 次运行）直接实例化 `apps/server/src` 的审批、委派、上下文、记忆、调度、本体和任务图服务，属于**运行时仓库的白盒集成测试**，不是评测控制面的代码。它们随 Hearth OS 的内部重构一起演进，因此归 hearth-os 所有。

```bash
npm run typecheck:scenarios
npm run scenario:report
npm run scenario:report -- --only approval-rejected-stops,unknown-effect-reconcile
```

- 清单：`scenarios/manifest.json`（唯一真源，含 id、title、mechanism、priority、fault、expectedInvariant、repeat、tags）。
- 报告：运行结束后输出 `scenario-report/1` JSON，默认落在 `.hearth/scenario-runs/<timestamp>/report.json`，并在终端打印一行 `HEARTH_SCENARIO_RESULT <json>`。
- Schema：`scenarios/schema/scenario-report.v1.json`，与 `@hearth/eval-contract` 中的同名文件保持一致；跨仓校验由 nightly 任务比对哈希。
- 证据：每次 run 写入 `evidence.json`，hearth-eval 只通过报告和证据文件消费，不 import 本仓源码。

运行使用内存或临时 SQLite、假用户、假偏好、假秘密和可控时钟，不读取真实账户或真实 `.hearth` 数据。
