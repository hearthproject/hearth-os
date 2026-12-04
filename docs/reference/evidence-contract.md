---
title: 证据契约
description: 每次运行的 manifest、trace、graders、日志与 run-evidence 字段边界。
---

# 证据契约

Hearth OS 的每次运行都要留下可复核的证据。证据写入独立 `evidence.sqlite` 与内容寻址 blob，不混入业务主库。

## 每次 run 的四个文件

评测控制面在 artifact `outputDir` 读取以下文件：

| 文件 | 内容 |
|---|---|
| `manifest.json` | case / run / task、时间分段、token 用量、成本、结果、产物 sha256 |
| `trace.json` | 事件序列：工具调用、错误、状态变化 |
| `graders.json` | deterministic 与 judge 的逐项结果、理由与证据引用 |
| `stdout.log` / `stderr.log` | 运行输出 |

## 运行时侧证据

每个终态 run 在任务工作区输出 `run-evidence.json`，包含：

- task / run / usage；
- checkpoint 引用与恢复决策；
- operations 与 cleanup 结算；
- artifacts 与 run 链；
- `agentMode` 等运行模式事实。

## 字段规则

- 缺失的 reward、token、耗时写 `null` 并附 warning，不写 0。
- 产物以 `relativePath` 为键，`sha256` 绑定内容；读取时以实际文件大小校正记录值。
- 证据写入失败不致命，记 `run.evidence-error`，不让评测因磁盘问题整体失败。
- 默认保留最近 200 个 run；清理只删除最旧的非当前实验目录。

## 与评测的边界

- OS 负责产生证据与 `run-evidence.json`。
- Eval 负责读取、评分、复核、统计与历史展示，不修改 OS 证据。
- 两侧通过 `@hearth/eval-contract` 的 schema 校验字段，不共享数据库。

接口字段见[评测桥接接口](./eval-bridge.md)。评测侧如何消费证据见 [hearth-eval：证据控制台](https://hearthproject.github.io/hearth-eval/guides/evidence-console.html)。
