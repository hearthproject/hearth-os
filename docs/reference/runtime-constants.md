# 运行时常量

> 本页由 `scripts/docs-constants.mjs` 从代码生成，请勿手改。运行 `npm run docs:constants` 更新，`npm run docs:constants:check` 校验漂移。

| 常量 | 值 | 含义 | 定义 |
|---|---:|---|---|
| `MAX_SUBAGENTS` | 4 | 单个 agent 工具实例可同时在跑的子代理数 | `apps/server/src/subagents.ts` |
| `MAX_TOTAL_SUBAGENTS` | 8 | 任务级子代理累计上限（声明值，强制逻辑见 Team v2） | `apps/server/src/subagents.ts` |
| `MAX_TODOS` | 30 | 运行期 todo 列表最大条数 | `packages/agent-runtime/src/harness/todo.ts` |
| `MAX_TODO_ITEMS` | 30 | Web 端 todo 编辑器最大条数（必须与 MAX_TODOS 一致） | `apps/web/src/components/TodoChecklist.tsx` |
| `MAX_FILES` | 1000 | 单个任务可发布的产物文件上限 | `apps/server/src/artifacts.ts` |
| `MAX_FILES_PER_TASK` | 500 | 单个任务保留的浏览器证据文件上限 | `apps/server/src/browser-evidence.ts` |
| `WECHAT_MAX_FILE_BYTES` | 26214400 (25 MiB) | 微信单文件发送上限 | `apps/server/src/im-media.ts` |
| `DEFAULT_MAX_FILE_BYTES` | 8388608 (8 MiB) | 资料库单文件索引上限 | `apps/server/src/library/indexer.ts` |
| `COMPACT_BUFFER_TOKENS` | 16000 tokens | 上下文压缩预留缓冲 token | `packages/agent-runtime/src/runtime/helpers.ts` |
| `MAX_SELF_MODIFICATIONS_PER_TASK` | 3 | 创造模式同一任务自动应用插件变更的上限 | `apps/server/src/plugin-host.ts` |
| `MAX_SNAPSHOTS` | 10 | 插件包与 lockfile 回滚快照保留份数 | `apps/server/src/plugin-package-snapshot.ts` |
