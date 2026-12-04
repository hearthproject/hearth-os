---
title: '工具目录、Token 预算与记忆运行时'
---

# 工具目录、Token 预算与记忆运行时

更新：2026-11-30。范围：工具元数据、参数修复、token 口径、prompt cache、延迟工具检索、library HNSW、memory 混合召回。

## 工具元数据是唯一事实源

`packages/agent-runtime/src/tool-metadata.ts` 为全部内置工具登记 `effect / idempotency / resources / approval / audited`。`createBuiltinTools()` 通过 `applyToolMetadata()` 合并到 `AgentToolDefinition`，运行时不再靠工具名猜 effect：

- `effectFromMetadata(name)` 是兜底；未知工具回落 `unknown`，不会被当成只读。
- `lintToolMetadata()` 检查缺条目、非法 effect、空 resources、外部状态突变却标 `idempotent`、definition 与 registry 矛盾、destructive 未审计。
- 新增工具必须先登记，否则 `tools.test.ts` 的 lint 会失败。

## 参数修复与 coercion

`tool-arguments.ts` 在 `runtime.ts` 的 `rejectInvalidArguments` 前运行：

1. `repairToolArgumentsJson` 去掉 code fence/前后散文、智能引号、尾逗号、单引号、无引号 key、字符串内裸换行。
2. `JSON.parse` 失败只修复一次。
3. `coerceToolArguments` 按 schema 递归转换 object/array/string/number/integer/boolean/anyOf/oneOf，包括 enum 大小写、数字布尔互转、嵌套 JSON 字符串。
4. 仍不匹配才记 `tool.rejected`，事件里带路径级 issues。

## Token 口径

`tokens.ts` 是预算与压缩的唯一估算入口：

- `estimateTextTokens`：CJK 每字 1 token，其余 4 字符/token；纯 ASCII 与原 `chars/4` 完全一致，避免历史数据跳变。
- `estimateAgentMessageTokens` 计入 parts 图片 token 与 toolCalls JSON。
- `TokenAnchor` 用 provider 返回的 input tokens 校准本地估算，偏差超过 15% 才刷新锚点。

## 提示缓存

`prompt-cache.ts`：

- `promptPrefixHash` 对稳定前缀做 sha256 取前 32 位。
- Anthropic：把最后一条 message 的 text block 标记 `cache_control: {type:"ephemeral"}`，不修改 system。
- OpenAI：仅 `api.openai.com` 增加 `prompt_cache_key`，避免向兼容网关发送未知字段。

## 延迟工具目录与检索

`ToolCatalog` 在工具数超过阈值时只直连高频工具，其余通过 `tool_search` / `tool_call` 暴露。`tool-retrieval.ts` 提供：

- BM25-lite lexical + 可选 query embedding 的 cosine；
- rerank：精确工具名 +8、动词 +3、向量相似度加权；
- 返回 `reason: exact_name | verb | lexical | vector | hybrid`；
- `tool_search` 执行后发 `tool.selection` 运行时事件，`native-executor` 落成 run progress 的 `selection` 字段（query/selected/reasons/hiddenCandidates），作为 `tool_selection` 指标的可复算来源。

限制：默认没有 query embedding，向量 lane 需要调用方注入；离线时退化为 lexical+rerank。

## 资料库 HNSW 索引

`apps/server/src/library/hnsw.ts` 是真实 HNSW（非近似壳）：

- level 由 `sha256(id)` 前 4 字节指数分布确定，跨进程可复现；
- `add` 贪心下降 + `searchLayer` + 最近 m 邻居双向连接 + 超容裁剪；
- `search` 从 entry 顶层下降，level 0 用 ef 候选；
- `serialize` 只存 `{version, dimensions, m, efConstruction, efSearch, entry, nodes:[{id, level, links}]}`，向量仍存 SQLite；`load(data, vectors)` 按 id 水合，丢向量节点丢弃。

`LibraryService.ensureVectorIndex` 在 ≤3000 chunk 时尝试从 `library.hnsw.graph.v1` 反序列化，否则全量构建；搜索用 `index.search` + `repository.getChunksByIds`，保留原 FTS + RRF 合并。索引为空或损坏时回退暴力 cosine，保证可用性。

## Memory 混合召回与衰减

`apps/server/src/memory-recall.ts`：

- `localTextVector` 是确定性的 hashed character n-gram 向量（256 维，L2 归一化），无需外部模型即可提供 dense lane；
- `reciprocalRankFusion` 使用与 library 相同的 k=60，把 lexical 与 dense 两路排名融合；
- `memoryDecayFactor` 按 tier 设置半衰期（instructions 730 天、curated 365、prospective 45、episodic 30），显式召回最多抵扣 30 天，并保留地板值；
- `detectMemoryConflict` 用 supersessionKey + 内容相似度区分“重复”与“冲突”；
- `memoryProvenanceView` 给 UI 提供 origin/source/trust/taint/confidence/verified/supersedes。

`MemoryService.recallQuery` 现在先取 lexical 候选，再算 dense lane，RRF 融合后乘衰减系数；常驻注入逻辑不变。Memory inspector（`apps/web/src/pages/MemoryPage.tsx`）展示 lane、tier、来源、冲突、衰减条，路由 `/memory` 不再重定向。

限制：dense lane 是本地 n-gram 向量，不是 provider embedding；接入真实 embedding 时替换 `localTextVector` 即可，RRF 与衰减不变。

