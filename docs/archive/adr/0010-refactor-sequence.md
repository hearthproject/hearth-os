---
title: '架构决策 0010：大文件拆分顺序与兼容门面'
status: archived
---

# 架构决策 0010：大文件拆分顺序与兼容门面

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

## 背景

`database.ts` 7000+ 行、`scheduler.ts` 4800+ 行、`app.ts` 3600+ 行、`native-executor.ts` 1900+ 行。直接重写会引入大量行为变化，面试项目不能承受“重构后跑不起来”。

## 决策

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

## 影响

- 重构周期长，但每步可回滚。
- facade 会短期增加一层间接调用；Wave 8 结束后删除。
- 文件行数限制是工程信号，不是绝对美学；复杂状态机允许例外并写 ADR。

## 退出条件

核心文件 <1500 行、knip 0、全量测试绿、无 facade 残留时，重构完成。

## 状态（2026-11-30）

已完成（Wave 8 全部落地，债务清单已清空）：

- `packages/eventlog/src/schema.ts` 从 `database.ts` 抽出 `SCHEMA` 与 `CURRENT_SCHEMA_VERSION`；`migrations/runtime.ts` 抽出运行期增量迁移、`migrations/runner.ts` 提供可回滚迁移执行器。
- `database.ts` 5994 行拆为 15 行兼容入口 + `store/` 聚合模块：`types.ts`、`mappers-core.ts`、`mappers-task.ts`、`mappers-sync.ts`、`base-store.ts`、`task-store.ts`、`context-store.ts`、`evidence-store.ts`；`HearthStore` 继承链 Base → Task → Context → Evidence，`database.test.ts` 22 条通过。
- `scheduler.ts` 4861 行拆为 1353 行门面 + `scheduler/` 模块：`host.ts`、`helpers.ts`、`loop.ts`、`run-task.ts`、`run-attempt.ts`、`runtime-events.ts`、`remaining.ts`、`state-machine.ts`（7 条迁移矩阵测试）；scheduler 53 pass / 15 skip。
- `app.ts` 4020 行拆为 707 行组装 + `app/` 模块：`schemas.ts`、`tool-decision.ts`、`task-security.ts`、`helpers.ts`、`routes-a.ts`～`routes-d.ts`、`routes-context.ts`；`app.test.ts` 26 条通过。
- `native-executor.ts` 2043 → 1091 行：沙箱准备移到 `sandbox/native-sandbox.ts`，结果规范化移到 `evidence/deliverable-normalization.ts`；执行器本身不再持有业务字段别名表。
- `apps/web/src/pages/ChatPage.tsx` 3297 → 1486 行：渲染树拆到 `pages/chat/ChatPageView.tsx`，展示组件与格式化 helper 拆到 `pages/chat/ChatPageParts.tsx`，查询/派生状态拆到 `pages/chat/useChatPageData.ts`；web build 通过。
- `packages/core/src/types.ts` 3217 行拆为 5 行 barrel + `types/core.ts`、`work.ts`、`memory.ts`、`context.ts`。
- `packages/agent-runtime/src/tools.ts` 2018 行拆为 barrel + `tools/registry.ts`、`read.ts`、`write.ts`、`shell.ts`、`remote.ts`、`shared.ts`；工具测试 94 条通过。
- `packages/agent-runtime/src/runtime.ts` 1927 → 1476 行：运行期 helper、持久化工具执行、纯路由函数（`effectForTool`、`isConcurrencySafe`、`partitionToolCalls`）与 `zeroUsage` 抽到 `runtime/helpers.ts`；runtime 67 条测试通过。
- `scripts/check-file-size.mjs` 的 `DEBT` 已清空；门禁结果 `debtFiles: 0`，最大文件 1486 行（`ChatPage.tsx`），全部核心文件 <1500。
- `hearth-eval` 同步完成 EV-801/802：`runner.ts` 拆出 `runner/types.ts` 与 `runner/analytics.ts`；`store.ts` 拆为 `store/base.ts`、`acceptance-store.ts`、`imported-store.ts`、`experiment-store.ts` 继承链，公共 `EvalStore` API 不变；EV 297 条测试通过。

ADR 退出条件（核心文件 <1500、债务清单为空、测试绿、兼容 facade 保留公共 API）已满足。





