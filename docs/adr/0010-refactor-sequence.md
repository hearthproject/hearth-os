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
