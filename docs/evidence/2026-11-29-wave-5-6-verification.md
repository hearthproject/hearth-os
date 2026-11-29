# Wave 5–6 验证快照（2026-11-29）

本文件只记录实际运行过的命令与结果，不补写未执行项。

## Hearth OS

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npx vitest run --coverage --maxWorkers=6` | 183 个测试文件通过、1 个跳过；1361 通过、17 跳过；覆盖率 statements 65.21%、branches 68.76%、functions 77.24%、lines 65.21%，均高于配置阈值 |
| `npm run test:web` | 5 个文件、8 条通过 |
| `npm run test:sandbox` | 13 条通过；ConPTY 单测在重试后通过 |
| `npm run lint` | 退出 0；输出既有 warning（Biome 不阻断） |
| `npm run knip` | 退出 0；输出既有基线，规则为 warn |
| `npm run docs:build` | 通过（VitePress，有 chunk size 提示） |
| `npm run docs:constants:check` | 通过 |
| `npm run bench:soak` | 100 session，completed 100、deadLetters 0、queue P95 37ms |
| `npx vitest run apps/server/src/merge/merge.test.ts` | 5 条通过，含三写成员 2 合并/1 冲突 |
| `npx vitest run apps/server/src/mcp-servers.test.ts` | 9 条通过 |
| `npx vitest run apps/server/src/observability-routes.test.ts` | 2 条通过 |

说明：`npx vitest run --coverage --maxWorkers=6` 的测试与覆盖率全部通过，但进程退出码为 1，原因是 Vitest 在长测试期间报 `[vitest-worker]: Timeout calling "onTaskUpdate"`。这是 worker RPC 心跳问题，不是测试断言或覆盖率阈值失败；本轮已将 merge 与 ConPTY 测试的超时和重试放宽，并把 MCP crash 请求拆到独立 server，避免被前一个慢调用排队。

## Hearth Eval

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm test` | 50 个文件、290 条通过 |
| `npm run test:web` | 1 条通过 |
| `npm run build` | 通过（Vite） |
| `npm run lint` | 退出 0；16 条既有 warning |
| `npm run knip` | 退出 0；输出既有基线 |
| `npm run docs:build` | 通过 |
| `npm run eval:holdout:check` | 通过；30 条 holdout 无源码泄漏 |
| `npx vitest run apps/eval-server/src/merge-cases.test.ts` | 4 条通过；MERGE01–03 fixture 全过 |
| `npx vitest run packages/eval-core/src/node.test.ts` | 2 条通过；v1 catalog 63 条，command grader 由 fixture 测试覆盖 |

## 结论

Wave 0–6 的代码、测试、UI、文档和证据均已落地。Docker 真实容器（`HEARTH_TEST_DOCKER=1`）未跑，因为本机 Docker 不可用；真实模型/真实 provider 的 soak 与 OTLP collector 导出仍是明确的后续项，不应被本轮合成证据覆盖。
