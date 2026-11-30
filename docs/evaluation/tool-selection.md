# 工具检索与延迟目录证据

更新：2026-11-30。证据等级：`implemented` + `fixture_verified`。

## 实现

- `packages/agent-runtime/src/tool-retrieval.ts`：BM25-lite 词法分、动词/精确名 rerank，可选 caller-supplied embedding 向量分。
- `packages/agent-runtime/src/harness/tool-catalog.ts`：延迟工具目录；只把当前轮需要的工具 schema 注入请求。
- 运行时在工具选择后写入 `tool.selection` 事件，字段包括 query、候选数、命中工具与 reason。

```ts
// 关键入口
retrieveTools(query, tools, { limit, threshold, queryEmbedding });
selectToolNames(alwaysOn, hits);
```

## Fixture 证据

`packages/agent-runtime/src/tool-retrieval.test.ts` 覆盖 5 个场景：

1. 截图请求命中 `capture_screen`；
2. 精确名命中 `read_file`，reason 为 `exact_name`；
3. limit/threshold 截断；
4. 注入 embedding 后向量 lane 命中；
5. always-on 工具保留且去重。

运行：

```powershell
cd D:\App\hearth-os
npx vitest run packages/agent-runtime/src/tool-retrieval.test.ts
```

## 指标口径

- `tool.selection` 事件用于回答“为什么选了这个工具”，不参与通过率。
- `tool_selection` A/B fixture 在 `hearth-eval`：`docs/reports/wave-7-memory-tool-ab.md`，TOOL-01…TOOL-10，seed 20261130。
- 延迟工具目录的收益必须与“全量注入”基线对比，不能单独引用命中率。

## 已知限制

- 默认没有 embedding provider；向量 lane 需要调用方注入向量，未注入时只跑词法 + rerank。
- 词法分是轻量 BM25-lite，不是完整 BM25/学习排序。
- 真实模型上的工具选择收益未跑；当前只有合成 fixture。
