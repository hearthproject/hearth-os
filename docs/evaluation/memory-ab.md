# Memory 混合召回与 A/B 证据

更新：2026-11-30。证据等级：`implemented` + `fixture_verified`。

## 实现

- `apps/server/src/memory-recall.ts`：词法 lane + 本地 deterministic hashed n-gram dense lane，使用 RRF 融合；`memoryDecayFactor` 按 tier（instructions / episodic）与 recallCount 衰减；`detectMemoryConflict` 基于 `supersessionKey` 区分重复与冲突。
- `apps/server/src/memory.ts`：持久化、来源、冲突解决 API、敏感标记、遗忘预览。
- `apps/web/src/pages/MemoryPage.tsx`：只读面板展示召回、冲突、衰减与 provenance。

## Fixture 证据

`apps/server/src/memory-recall.test.ts` 覆盖：

1. n-gram 向量确定性、单位长度；
2. 同义改写相似度高于无关文本；
3. RRF 双 lane 融合分数；
4. episodic 比 instructions 衰减更快，recall 提升衰减因子；
5. 重复与冲突的区分；
6. provenance/冲突视图字段。

运行：

```powershell
cd D:\App\hearth-os
npx vitest run apps/server/src/memory-recall.test.ts apps/server/src/memory.test.ts
```

## A/B 口径

Memory 的 A/B 不按“记忆条数”讲故事，而按配对 case：

- 位置：`hearth-eval` 的 `packages/eval-core/src/memory-tool-ab.test.ts`；
- 变体：`baseline-lexical` vs `candidate-hybrid-rrf`；
- 样本：MEM-01…MEM-10，按 `caseKey + repetition` 对齐；
- seed：20261130；bootstrap 2000 次；
- 报告：`hearth-eval/docs/reports/wave-7-memory-tool-ab.md`。

## 已知限制

- dense lane 是本地 n-gram 向量，不调用 embedding API；语义召回是近似，不是 provider embedding。
- 冲突解决仍走 API，UI 是只读面板。
- 合成 fixture 的 9/10 不是模型通过率，不得对外写成 live 分数。
