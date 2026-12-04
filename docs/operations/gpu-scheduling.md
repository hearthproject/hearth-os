---
title: 'GPU 感知与动态调度'
---

# GPU 感知与动态调度

日期：2026-12-01（CST）  
状态：已落地最小实现（进程内调度层）；Redis 队列 Worker 版待实现

## 目标

在本地模型/重计算任务场景下，避免资源水位过高时继续拉起新任务导致系统卡死或雪崩。  
当 CPU 或 GPU 显存超过阈值时，调度器应触发背压（Backpressure）：

- 暂停消费新队列任务；
- 或熔断并返回“系统繁忙”，把任务留待稍后处理。

当前实现采用**熔断 + 可恢复错误**：检测到压力时，不启动新任务，并将待调度任务标记为 `recoverable`，错误类型为 `resource_pressure`，提示“系统繁忙，当前资源水位过高，请稍后重试”。

## 当前实现

### 1. 资源水位采样

代码：`apps/server/src/resource-pressure.ts`

- **CPU**：通过 `os.cpus()` 做 250ms 采样，计算全核 busy 百分比。
- **GPU 显存**：通过 `nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader,nounits` 获取已用/总显存，计算占用百分比；超时 1500ms。
- **缓存**：默认 5 秒缓存，避免每次调度 tick 都重复采样。
- **容错**：`nvidia-smi` 不存在、超时或输出异常时，GPU 指标返回 `null`，不影响 CPU 判断。

### 2. 调度器背压接入

代码：`apps/server/src/scheduler/loop.ts`

`scheduleAvailable()` 在挑选 queued 任务后、启动任务前调用 `getResourcePressure()`：

1. 若 `pressure.pressured === true`：
   - 不启动任何新任务（`return 0`）；
   - 对本轮待调度的 queued 任务写入 `recoverable` 状态；
   - 写入错误：
     - `kind: "resource_pressure"`
     - `message: "系统繁忙，当前资源水位过高，请稍后重试（...）"`
     - `recoverable: true`
     - `guidance: "等待 CPU/GPU 资源回落后重试，或调大阈值..."`
   - 打印 `[scheduler] backpressure: ...` 警告日志。
2. 若无压力：按原有逻辑检查 executor 可用性、会话冲突、delegation 占用后启动任务。

### 3. 调度唤醒不留丢失窗口

`getResourcePressure()` 是异步的，`scheduleAvailable()` 在扫描 queued 任务后会让出事件循环。如果 `task.created` 恰好落在这个窗口，旧实现会先丢掉 `wake()`，再进入 `waitForWake()` 永久等待。现在 `wake()` 在没有等待者时置 `wakePending`，`waitForWake()` 先消费 pending 再挂起；`Scheduler.start()` 会清空残留标记。`scheduler-wake.test.ts` 固化这两个顺序。

## 配置项

| 环境变量 | 默认值 | 说明 |
|---|---:|---|
| `HEARTH_BACKPRESSURE_ENABLED` | `0` | 默认关闭，设为 `1` 开启背压检查。背压会在调度循环里做 250ms CPU 采样；默认开启会让使用 fake timers 的测试挂起，也会在 CI 高负载时把整批 queued 任务误标为 `recoverable`。 |
| `HEARTH_CPU_PRESSURE_PERCENT` | `90` | CPU busy 百分比阈值，达到或超过则触发。 |
| `HEARTH_GPU_PRESSURE_PERCENT` | `85` | GPU 显存占用百分比阈值，达到或超过则触发。 |
| `HEARTH_BACKPRESSURE_CACHE_MS` | `5000` | 资源采样缓存时间（毫秒）。 |

示例（PowerShell）：

```powershell
$env:HEARTH_BACKPRESSURE_ENABLED="1"
$env:HEARTH_CPU_PRESSURE_PERCENT="90"
$env:HEARTH_GPU_PRESSURE_PERCENT="85"
$env:HEARTH_BACKPRESSURE_CACHE_MS="5000"
npm run dev
```

## 验收方式

1. 启动 hearth-os，并确保有本地模型推理占用 CPU（或 GPU 显存达到阈值）。
2. 发送一条会进入任务队列的消息/任务。
3. 观察服务端日志出现 `[scheduler] backpressure: ...`。
4. 任务应变为 `recoverable`，错误为 `resource_pressure`，UI/接口可见“系统繁忙...”。
5. 资源回落后，用户可手动重试任务。

## 已知边界

- **不是 Redis 队列**：当前是在 scheduler 进程内做调度前检查，不是独立 Worker 消费 Redis 队列。
- **恢复策略是手动重试**：当前触发后任务标记为 `recoverable`，不会在资源回落后自动重新入队执行。
- **GPU 检测依赖 `nvidia-smi`**：无 NVIDIA 驱动、无 `nvidia-smi`、或非 NVIDIA GPU 时，GPU 指标不可用，只能走 CPU/其他策略。
- **CPU 采样是短窗口估算**：250ms 采样能快速反映当前负载，但不是长时间平滑指标。
- **阈值是静态配置**：未按任务类型、模型大小、执行器或租户做动态阈值。

## 后续演进

1. **队列化削峰填谷**：在 API/任务入口与执行器之间引入 Redis + BullMQ（或等价队列），支持入队、并发控制、重试、死信。
2. **自动恢复**：资源回落后自动将 `resource_pressure` recoverable 任务重新置为 `queued`，或由 worker 恢复消费。
3. **多维资源感知**：增加内存、磁盘 IO、模型加载状态、推理并发数、请求排队长度等指标。
4. **策略分级**：普通任务排队等待，高优先级任务可有限放行；支持按租户/模型/执行器限流。
5. **可观测性**：暴露背压触发次数、当前水位、被延迟任务数、恢复耗时等指标到 `/api/health` 或 metrics。
