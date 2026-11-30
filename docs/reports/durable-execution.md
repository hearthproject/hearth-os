# Durable execution: ledger, crash matrix, failure modes

更新：2026-11-30。证据等级：`implemented`；崩溃恢复用故障注入与单测验证，未做真实断电实验。

## 问题

Hearth 的任务不是一次 HTTP 请求：模型调用、工具执行、审批等待、子 Agent 合并都可能跨越分钟到天。进程被杀、机器重启、provider 超时后，系统必须回答三个问题：

1. 已经发生了什么（副作用是否提交）；
2. 接下来从哪一步继续（不会重复写文件或重复发消息）；
3. 哪些结果未知（必须显式标 `unknown`，不能猜）。

## 账本：eventlog 是唯一事实源

`packages/eventlog/src/database.ts` 的 `HearthStore` 用 SQLite WAL 保存 append-only 事件；`apps/server/src/service.ts` 把任务状态、run、审批、产物都投影成事件。关键约束：

- 每个事件有 `seq`、`id`、`taskId`、`runId`、`originInstanceId`、`createdAt`；
- 本地写入与远端复制共用 `originSeq`，冲突不覆盖，按 `seq` 重放；
- 读模型从事件重放得出，重启后不依赖内存缓存；
- `applyEvent` 是唯一状态迁移入口，UI/CLI/测试读同一份投影。

## Run journal 与 checkpoint

`packages/agent-runtime/src/journal.ts` 记录每一步的意图与结果：

- `intent` 先落盘，再执行工具；崩溃后能看到“已声明但未完成”的步骤；
- `checkpoint` 保存消息、todo、已暴露工具、预算消耗与当前 turn；
- 恢复时校验 `toolsDigest`：工具 schema 变了就拒绝静默续跑，要求重新规划；
- 工具结果按 `idempotency` 分类：`idempotent` 可重放，`at-most-once` 只能查结果，`non-idempotent` 必须人工确认。

`packages/agent-runtime/src/runtime.ts` 的 `recoverRun` 读取 journal，跳过已提交的 tool call，把未知结果转成 `tool.orphaned`，再决定继续或失败。

## Scheduler 的 lease 与恢复

`apps/server/src/scheduler.ts`：

- 任务领取写 lease（worker、过期时间、心跳）；lease 过期后其他 worker 才能接管；
- 接管时先跑 `recover`：读 run journal、事件账本、产物目录，判断是“未开始 / 执行中 / 结果未知”；
- 结果未知的任务进入 `recoverable`，等待人工确认，不自动重跑有副作用的步骤；
- 预算按 turn/tool call/token/duration 四项累计，恢复后从账本读取已消耗值，不重置。

## 崩溃矩阵

| 崩溃点 | 账本状态 | 恢复动作 | 风险 |
| --- | --- | --- | --- |
| 模型请求发出前 | 只有 turn intent | 重新调用模型 | 无副作用 |
| 模型流式中 | 部分 delta 已落盘 | 丢弃半截消息，重发请求 | 重复 token 成本 |
| 工具 intent 后、执行前 | intent 存在，无结果 | 标 `orphaned`，按 idempotency 决定重放/询问 | 非幂等工具可能重复 |
| 工具执行后、结果落盘前 | 结果未知 | 查工具自身状态（文件 mtime、消息 ID） | 需要人工确认 |
| 结果落盘后、checkpoint 前 | 结果存在 | 重放 journal 到结果，重建 checkpoint | 无 |
| checkpoint 后、下一 turn 前 | 一致 | 直接从 checkpoint 继续 | 无 |
| 审批等待中 | 审批记录 pending | 重启后仍等待，不自动批准 | 无 |
| 合并冲突 | merge 结果已落盘 | 保留分支，等待人工 | 不自动覆盖 |

## 失败模式与对策

- **重复副作用**：靠 `idempotency` + `effect` + 审批；未知工具按 `unknown` 处理。
- **账本分叉**：`originSeq` 只追加，冲突进人工队列，不静默 last-write-wins。
- **checkpoint 损坏**：校验 hash，失败则回退到上一 checkpoint；连续失败标 `fatalCheckpointFailure`。
- **lease 抖动**：心跳 + 过期接管 + 单写者约束；接管前必须完成 recover。
- **预算漂移**：token 估算用 provider usage 锚点校准；恢复后从账本重算，不信任内存计数。

## 测试与限制

- `packages/agent-runtime/src/journal.test.ts`、`apps/server/src/scheduler.test.ts` 覆盖中断/恢复/lease 过期；
- 故障注入是进程内模拟，不是真实断电；SQLite WAL 的磁盘损坏未验证；
- 跨机器复制只验证了单实例 + 远端事件合并，没有多写者并发压测。
