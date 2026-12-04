---
title: '运行时操作与恢复闸门'
description: 'T1/T2 操作合同、单一事件日志、HostKernel 阶段化恢复与持久后台进程。'
outline: [2, 3]
---

# 运行时操作与恢复闸门

## 目的

工具调用不能只靠内存里的 `Promise` 记录。进程在写文件、发外部消息或执行命令的中途崩溃时，下一进程必须知道“这个操作是否已经发生”，否则会重复副作用。

M1 引入 T1/T2 操作合同：

| 阶段 | 持久事实 | 含义 |
| --- | --- | --- |
| `prepared` | 意图、参数摘要、权限摘要、`beforeDigest` | 还没有执行任何副作用 |
| `dispatched` | T1 已提交 | 工具可能已经开始，副作用可能发生 |
| `settled` | T2 已提交 | 结果已知，可以安全继续 |
| `unknown` | 结算失败、超时、中止、外部写无回执 | 结果未知，禁止自动重放 |

`operationId = runId + ":" + toolCallId`。同一 `operationId` 的 `prepare` 幂等；`dispatch` 第二次会被拒绝；`settle` 对同一结果幂等，不同结果会被拒绝。

## 存储

- 服务端：SQLite `run_operations`；与 runtime journal、背景进程注册表一起在 schema v40 引入，当前 schema 已演进到 v45。
- standalone / 评测：`JsonlOperationLedger`，每次状态转换追加一行并 `fsync`；重启时回放，损坏的尾行忽略。
- runtime 只依赖 `OperationLedger` 接口，不直接依赖 `node:sqlite`；server 通过 `SqliteOperationLedger` 注入。

关键字段：

- `args_hash`：防止同一 `operationId` 换参数重放。
- `before_digest`：本地写执行前的目标文件摘要，供恢复时判断写入是否已经落地。
- `effect`：`read` / `local_write` / `external_write` / `destructive` / `unknown`。
- `effect_ref` / `receipt_json`：外部写的回执和外部效果引用。

## Runtime 接入点

1. 工具审批通过后，先 `prepare`，再 `dispatch`，然后才启动工具。
2. 工具通过 `ToolExecutionHandle` 执行：超时或父级取消时 `AbortController.abort()`，等待 5 秒协作退出；仍未退出则返回 `TOOL_TIMEOUT` / `TOOL_ABORTED` 和 `orphaned` 标记。
3. 工具返回后 `settle`。正常返回为 `settled`；抛错、超时、中止为 `unknown`。
4. 已经在 `dispatched` / `unknown` / `settled` 的同一操作，下一进程不会再次执行，而是把 `operationUnsettled` 结果交给模型并提示先核对状态。
5. `external_write` 成功但没有 `metadata.receipt` 时，操作记为 `unknown`，run 以失败停车，等待人工核对；不会把“没有回执”当成成功继续。

## Windows 进程树

Windows 下 `taskkill /T` 在“父进程刚创建子进程”的窗口里可能返回“operation not supported”，留下孤儿。`killShellSession` 先枚举 `Win32_Process` 的父子关系，从叶子向根 `Stop-Process`，再执行 `taskkill /T /F` 兜底。

## 单一持久事实源

服务端不再写 `.hearth/journals/<run>/events.jsonl`。`SqliteRuntimeJournal` 把 runtime 的 `run.start`、`message`、`tool.dispatched`、`tool.settled`、`checkpoint`、`run.end` 等事实写入 SQLite `events`；JSONL journal 只保留给 standalone / 评测模式。

- 事件类型：`runtime.run.started`、`runtime.message`、`runtime.tool.dispatched`、`runtime.tool.settled`、`runtime.checkpoint`、`runtime.run.ended`，其余用 `runtime.event` 保留原始类型。
- checkpoint 文件是物化视图。写入文件前先追加 `runtime.checkpoint.snapshot` 事件，事件 payload 带完整 `AgentCheckpoint`；`run_checkpoints.event_seq` 指向该事件。
- 恢复时先校验 checkpoint 文件的 sha256；文件缺失或损坏时回退到 `runtime.checkpoint.snapshot` 事件，再从 `event_seq` 之后回放 `runtime.message` / `runtime.tool.settled`，补齐检查点后的消息。
- 旧版本没有 `event_seq` 的 checkpoint 仍可按原有 JSONL journal 路径恢复，迁移期不丢历史任务。

## 宿主租约与阶段化恢复

`HostKernel` 持有数据目录的唯一宿主租约，并在调度器恢复完成前保持 `/api/ready` 为 503。启动阶段按 `lease → store → operations → runs → tasks → background → ready` 推进；`recovering` 和 `draining` 期间，创建任务和继续对话的写路由返回 `HOST_NOT_READY`。

- 租约文件为 `hearth.host.lock`，同时记录 PID 和进程创建时间。PID 被系统复用时，创建时间不匹配会被判为陈旧锁；进程正常退出会删除锁文件。
- `HostKernel.stop()` 先把状态切到 `draining`，由调度器停止接收新任务、取消在跑 run、释放任务租约，最后释放宿主租约。
- `/api/health` 返回 `host` 快照：`phase`、`step`、`readyAt`、`error` 和租约信息，桌面 supervisor 与诊断页可直接观察卡在哪个阶段。

### 跨重启的用户可见恢复

启动恢复不再只写一句“服务重启中断了上一轮执行”。每个被中断的 run 会保留结构化失败（`kind/message/code/details`），`GET /api/tasks/:id` 同时返回 `resume` 检查点引用和 `recovery`（`resume | reconcile | manual`，以及带 `toolName` / `operationId` / `effect` 的 blocking reasons）。界面据此在运行块里展示错误码、逐条原因和恢复动作：

- `resume`：显示“继续执行”，从最近证明过的 checkpoint 恢复。
- `reconcile`：显示“我已核对，继续执行”。该动作只把结果未知的 `dispatched` 操作记为 `unknown + USER_RECONCILED`，并在事件日志留下审计记录；不会伪装成 `settled`，也不会重放可能已经发生的写操作。
- `manual`：权限变化、检查点损坏、运行过旧等硬性条件只展示原因，不接受“我已核对”绕过，避免把不可恢复的运行误续上。

用户不点击时任务保持 `recoverable`，重启应用后依旧可见，不会丢成一条没有下文的失败消息。

## 宿主机执行

shell、浏览器与桌面工具直接在当前用户会话中启动子进程。没有 AppContainer、容器或代理层；命令策略在 spawn 前拒绝已知破坏性模式，动作策略决定工具是否放行，但都不构成内核级隔离。

`shell` 使用管道 stdin/stdout，支持 `background`、`yieldMs`、超时与 `shell_input` 写入标准输入。没有 PTY，也不再提供 `shell_resize`。超时会终止整个进程树；Windows 侧通过后台任务注册表记录 PID 与启动时间，供恢复时判断。

## 持久后台任务

每个 shell 会话在启动时写入 SQLite `background_processes`（`session_id`、`pid`、`start_time`、`command`、`output_path`、`task_id`、`run_id`、`status`、`exit_code`）。表由 `SqliteBackgroundTaskRegistry` 在同一个 `HearthStore` 连接上创建，保持单 SQLite 写者。

- `pid` 是 shell 子进程；`start_time` 使用启动时记录的进程创建时间。
- 正常退出写 `exited`，主动停止写 `killed`。
- 宿主启动时 `recoverLost()` 扫描 `running` 记录，只标记 `lost`。 Hearth 不再核验 PID 创建时间，也不向无法确认身份的 PID 发送信号，避免误杀复用 PID 的进程。
- 内存 Map 仍是运行中会话的输出来源；`shell_output` / `shell_wait` / `shell_kill` 在 Map 找不到时回退到注册表与日志文件，并向模型明确返回 `lost`。

## 物理清理与终态证据

0.3.4 把“业务结算”和“物理清理”拆成两条账：工具 `settle` 只代表结果已知，终态 run 还要执行 cleanup，才能真正结束已登记的 shell 进程，并把 `confirmed / failed` 写回 `run_operations`。没有 cleanup handler 的资源会明确记 `failed` 并留下原因，而不是假装清干净。

- 每个终态 run 输出 `run-evidence.json`：task/run/usage、checkpoint 引用、恢复决策、operations/cleanup、artifacts 与 run 链。
- 恢复闸门沿父 run 链检查 prepared/dispatched 操作、运行中后台进程和 checkpoint proof；checkpoint proof 增加 `toolsDigest`，工具集变化在恢复时可见。
- 模型响应被截断且携带工具调用时，整批调用丢弃，连续 3 次失败；非法工具入参只产生 `tool.rejected`，不写操作账本。
- 重试不再复制整个 `.hearth`，只继承已发布产物与 checkpoint 引用的 tool-results；`storage:prune` 按保留期、活跃 run、未结算操作和 checkpoint 引用回收旧 run 与未引用输出。




