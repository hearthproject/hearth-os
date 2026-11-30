# ADR-0010：God file 拆分顺序与兼容 facade

## Context

`database.ts` 7000+ 行、`scheduler.ts` 4800+ 行、`app.ts` 3600+ 行、`native-executor.ts` 1900+ 行。直接重写会引入大量行为变化，面试项目不能承受“重构后跑不起来”。

## Decision

拆分顺序固定：
1. 先加 lint/knip/coverage 门禁，记录基线。
2. 先抽 repository 接口 + migration runner，保留 `HearthStore` facade。
3. 按聚合拆 store：task/run → evidence/policy → memory/library。
4. 抽 scheduler 纯函数状态机，再拆 run loop/budget/recovery。
5. 拆 app 路由、executor、runtime；每步只移动代码，不改行为。
6. 最后删除 facade 和 dead code。

规则：
- 一个 commit 只拆一个边界；拆完必须全量测试通过。
- 公共 API 不变；内部 import 可以变。
- 新文件超过 1500 行视为失败；旧文件用渐进 allowlist，不一次性卡死。

## Consequences

- 重构周期长，但每步可回滚。
- facade 会短期增加一层间接调用；Wave 8 结束后删除。
- 文件行数限制是工程信号，不是绝对美学；复杂状态机允许例外并写 ADR。

## Exit criteria

核心文件 <1500 行、knip 0、全量测试绿、无 facade 残留时，重构完成。

## Status（2026-11-30）

已完成：

- `packages/eventlog/src/schema.ts` 从 `database.ts` 抽出 `SCHEMA` 与 `CURRENT_SCHEMA_VERSION`（946 行），随后 `migrations/runtime.ts` 抽出运行期增量迁移、`migrations/runner.ts` 提供可回滚的迁移执行器；`database.ts` 降到 5994 行；`database.test.ts` 22 条全绿。
- `store/meta-repository.ts` 抽出 `app_meta` repository，`HearthStore` 保留兼容方法；`store/repositories.ts` 声明 Task/Run 目标接口。
- `scripts/check-file-size.mjs` 成为 CI 门禁：新文件 >1500 行直接失败；存量文件记录基线，只允许下降，不允许增长；`packages/*` 不得 import `apps/*`。
- `apps/server/src/goals.ts` 的文本 helper 抽到 `goal-text.ts`，降到 1500 行以下（债务清单移除）。
- `packages/eval-core` 的 runner 已 <1500 行（1446）。
- knip 清零：删除 105 个未使用 export，构建脚本/MCP 入口/fixture 按动态入口 ignore，`npm run knip` exit 0。
- 0.9.0 安装包构建与静默安装通过（见 `docs/releases/install-acceptance.md`）。

未完成（债务清单与基线见 `scripts/check-file-size.mjs`）：

- `scheduler.ts`、`app.ts`、`ChatPage.tsx`、`core/types.ts`、`tools.ts`、`runtime.ts` 仍在债务清单；`native-executor.ts` 已从 2043 行降到 1091 行，债务项已移除；
- task/run/evidence repository 仍以 `HearthStore` 方法形式存在，尚未物理搬出。
- 新增：`native-executor` 的沙箱准备抽到 `sandbox/native-sandbox.ts`，结果规范化抽到 `evidence/deliverable-normalization.ts`；scheduler 纯函数状态机落在 `scheduler/state-machine.ts`（含 7 条单测）。

拆分顺序不变：先 store，再 scheduler 纯函数，再 routes/executor/runtime；每一步只移动代码，保持公共 API 与事件契约不变。

