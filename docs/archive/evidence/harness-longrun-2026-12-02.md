---
title: 'Agent 执行框架长跑矩阵（2026-12-02）'
status: archived
---

# Agent 执行框架长跑矩阵（2026-12-02）

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

本矩阵使用确定性 fake model 离线运行，不调用 API，不访问网络，也不代表真实供应商或模型质量。

- 用例：**18/18 通过**
- 最大估算上下文峰值：**658 tokens**
- 模拟恢复次数：**3**
- 观察到的上下文压缩次数：**10**

| 用例 | 结果 | 耗时 | 关键记录 |
| --- | --- | --- | --- |
| 500 轮 | 通过 | 941ms | tokenPeak: 658，checkpoints: 1244 |
| 连续重启两次 | 通过 | 17ms | recoveries: 2，tokenPeak: 351 |
| 检查点磁盘失败 | 通过 | 4ms | failures: 1 |
| 429 与 5xx 重试 | 通过 | 85ms | retries: 5，recoveries: 1 |
| 长度续写 | 通过 | 387ms | retries: 3，failures: 1 |
| 20MB 工具输出 | 通过 | 41ms | artifactBytes: 20971520 |
| 100 个工具 | 通过 | 9ms | exposed: 1，matched: 3 |
| 目标模式 20 轮 | 通过 | 50ms | turns: 20，tokenPeak: 523 |
| 目标验证器 | 通过 | 13ms | rejected: 1 |
| 子 Agent 停滞与恢复 | 通过 | 12ms | stalls: 1，resumes: 1 |
| 活跃工作完成门禁 | 通过 | 10ms | gated: 1 |
| 20 次上下文压缩 | 通过 | 71ms | compactions: 10 |
| 崩溃点：prepare 之后 | 通过 | 71ms | crashPoint: after-prepare，executions: 3 |
| 崩溃点：dispatch 之后 | 通过 | 40ms | crashPoint: after-dispatch，executions: 0 |
| 崩溃点：工具执行中 | 通过 | 53ms | crashPoint: mid-tool，executions: 3 |
| 崩溃点：settle 之后 | 通过 | 42ms | crashPoint: after-settle，executions: 3 |
| 崩溃点：checkpoint 之后 | 通过 | 54ms | crashPoint: after-checkpoint，executions: 3 |
| 崩溃点：cleanup 之后 | 通过 | 74ms | crashPoint: after-cleanup，executions: 0 |

## 运行环境

- 运行时：`packages/agent-runtime` 与确定性 fake model。
- 命令：`npm run test:longrun`。
- 范围：检查点存活、连续重启、供应商错误、长度截断续写、大工具输出、工具目录、目标验证、子 Agent 停滞和活跃工作完成门禁。

本记录证明执行框架的状态机与恢复路径，不证明真实模型通过率、真实网络故障恢复或数周长期运行能力。

