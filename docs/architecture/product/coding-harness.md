---
title: '编码任务执行框架'
description: 'Hearth 原生执行器的编码配置：编辑契约、验证门禁、工具循环、上下文续接与基准适配。'
---

# 编码任务执行框架

Hearth 的原生执行器是通用 Agent 运行时。本页说明叠加在它之上的编码配置，以及它相对 opencode、pi 这类编码 Harness 补齐的差距。

## 目标

- **一套运行时，两种配置**：`general` 保留办公与文档行为；`coding` 启用仓库感知提示词、更强的编辑/搜索/shell 工具、计划/待办/验证循环和恢复快照。两种配置默认都不设轮次、工具调用、token 或墙钟预算。
- **编码循环对齐 pi，并在验证、计划、后台进程和可基准化上更强**；在不引入 Effect runtime、插件市场、多客户端、codemode 和 provider 矩阵的前提下，覆盖 opencode 核心 Harness 的大部分能力。
- **每项能力都能在不调用模型的情况下测试**。模型质量另行用公开基准衡量。

## 补齐的差距

| 领域 | 之前 | 后果 |
|---|---|---|
| 编辑 | 只接受精确 `oldText` 匹配 | CRLF、缩进和 Unicode 引号漂移会失败，模型反复盲试 |
| 搜索 | 手写遍历器，扩展名白名单很窄 | 漏掉 Java、Go、Rust、生成文件和隐藏文件 |
| Shell | 每次调用一个 `spawn`，超时杀进程树 | 服务器、watcher、REPL 和长构建无法使用 |
| 上下文 | 8k 字符截断；旧工具输出永久保留 | 失败信息滚出上下文；压缩可能拆散工具对 |
| 完成 | 只检查 JSON 交付物 | 编码任务可以没跑测试就“完成” |
| 循环 | 串行工具调用；相同调用直接跳过 | 只读批次慢；重试被惩罚而不是识别无进展 |
| 提示词 | 中文办公指令加基准关键词规则 | 对仓库工作先验错误 |
| 预算 | 标准模式 24 轮 / 64 次工具调用 | 真实编码任务在验证前就超预算 |

## 结构

```text
apps/server/src/native-executor.ts
  配置选择 -> 编码提示词 / 预算 / 权限
        |
packages/agent-runtime/src/runtime.ts
  调度、工具批分区、计划门禁、单工具超时、
  无进展检测、steering、检查点、编辑后钩子
        |
packages/agent-runtime/src/tools.ts
  读/写/编辑/补丁、shell 会话、待办、测试、诊断、
  计划、快照、记忆、目标、shell_wait
        |
packages/agent-runtime/src/harness/*
  配置、Agent 配置、环境、指令、项目配置、
  提示词分段、文件状态、编辑匹配、省略检测、输出截断、
  shell 会话、搜索、待办、验证、计划、快照、检查点状态、
  压缩后恢复、命令策略、记忆、目标
```

`harness/*` 是纯函数或小状态对象，不 import 服务端，可直接单测。

## 编码配置

默认启用；设置 `HEARTH_CODING_HARNESS=0` 可强制回到通用配置。满足任一条件时任务选择 `coding`：

- `taskKind === "workspace"`；
- 工作区包含 `.git`；
- 任务文本提到代码执行或 GitHub 操作。

编码配置使用 `CODING_RUN_BUDGET`，默认为空：除非调用方显式传入预算，否则没有轮次、工具调用、token 或墙钟上限。提示词只列出当前运行真正可调用的工具，包括文件 ACI（`read_file`、`edit_file`、`apply_patch`）、搜索、shell 会话（`shell`、`shell_output`、`shell_kill`、`shell_wait`）、待办、测试、诊断、计划、快照（`rewind`、`rewind_turn`）、有类型子 Agent（`agent`、`agent_wait`、`agent_status`、`agent_kill`）、仓库记忆和持久目标。

## 提示词分段

`codingPromptSections` 返回稳定、可组合的分段：`rules`、`tools`、`environment`、`memory`、`instructions`、`mode`、`skills`、`extra`。`codingSystemPrompt` 只拼接非空分段，调用方可以单独检查或复用某一段。计划模式分段始终存在，且由运行时门禁兜底，不只靠提示词。

## 编辑契约

1. 编辑前必须读过文件，除非调用 `write_file` 时传 `overwrite=true`。
2. 匹配前统一转 LF 并去掉 BOM，写入时恢复原格式。
3. 匹配分层：精确、行裁剪、空白归一、缩进、块锚点、相似度和 Unicode 归一。每一层都必须产生唯一匹配。Unicode 匹配会解码 `\uXXXX`、`\xNN`，折叠弯引号和零宽字符，同时保留原文件偏移。
4. `edit_file` 与 `apply_patch` 都拒绝省略占位符（`...`、`// ... existing code ...`、`// 其余不变`），不会把占位符写成真实代码。
5. 多编辑原子执行：任一编辑失败，文件保持原样。
6. 每次变更都在任务输出目录保存上一版快照并返回快照 id。快照按轮分组；`rewind_turn` 恢复上一个完成轮或指定轮。
7. 未变化区间重复读取时返回简短提示，除非 `force=true`。二进制文件和缺失路径返回可操作的错误，并给出相似文件名建议。
8. 成功的文件变更工具可触发可选 `afterEdit` 钩子；钩子失败只记通知，不中止运行。

## 验证契约

编码任务的 `finish_task` 在以下情况被拒绝：

- 仍有未完成待办；
- 仓库有变更，但总结没有说明这是只读任务；
- 变更文件残留冲突标记；
- 代码变了却从未运行测试；
- 最新诊断仍有错误。

`run_tests` 与 `diagnostics` 使用检测到的项目命令，把结果写进进度账本，并返回结构化失败元数据。

## 循环契约

- 连续只读工具可按 `maxParallelTools` 并行。混合批次围绕顺序写工具分区：写前与写后的读保持原顺序，授权和预算仍逐次计算。
- 计划模式在工具边界强制执行。未在白名单的工具在执行前拒绝，`shell` 只能跑批准的只读命令。
- 每个工具有超时。超时的 shell 命令迁移到后台会话，而不是杀掉整棵进程树。
- 重复相同调用允许到一定次数；连续五对相同调用/结果会以明确的“无进展”信息停止运行。
- Steering 消息在轮边界消费；后台子 Agent 完成通知也走这个通道。
- 压缩保留完整的 assistant/tool 对，最近工具输出保持原样，较旧输出用头尾裁剪，并注入进度账本和项目指令。
- 压缩后由 `<post_compact_context>` 块恢复模式、最近读过的文件及哈希与区间、未完成待办、活动计划、活动技能和子 Agent。
- 原生检查点持久化工具状态与模式。恢复只恢复工具状态；历史用量仍由调度器扣除，单次尝试计数器从零开始，不重复计费。

## 上下文续接

压缩摘要为九段结构化报告：主请求与意图、关键技术概念、文件与代码段、错误与修复、问题解决、全部用户消息、待办、当前工作、建议下一步。摘要必须引用真实路径、行号和命令；编造的进度会在复核时被拒绝。

压缩后清空读取状态，避免把摘要当成原始工具输出；`ranges` 只在文件内容哈希仍匹配时阻止重复读取。

## 子 Agent 编排

`agent` 是有类型的入口，配置如下：

| 配置 | 模式 | 隔离 | 用途 |
|---|---|---|---|
| `explore` | plan | 只读 | 定位代码并回答提问 |
| `plan` | plan | 只读 | 产出实现计划 |
| `review` | plan | 只读 | 检查 diff 缺陷 |
| `general-purpose` | build | worktree | 独立实现 |

`delegate_task` 保留为兼容别名。后台 Agent 立即返回 id，由 `agent_wait`、`agent_status`、`agent_kill` 管理；父任务取消会传播到子任务。每个子任务写 JSONL 轨迹，含提示词、摘要、用量、消息、分支和提交。完成通知以 steering 消息注入父任务，不重写父历史。

## 长程状态

- `shell_wait` 等待后台进程退出、匹配输出或超时，默认 60 秒、上限 10 分钟；超时后进程继续运行并返回当前输出。
- 仓库记忆在 `.hearth/memory`，索引为 `MEMORY.md`；`memory_read`、`memory_write`、`memory_search` 对编码和只读配置开放。索引限制 200 行 / 25 KB，启动时注入；主题正文按需加载。
- 长程目标在 `.hearth/goal.json`；`get_goal`、`create_goal`、`update_goal` 持久化标题、目标、约束、成功标准和计划路径。只允许一个活动目标。目标活动时 `finish_task` 被拒绝；轮次跨运行累计，但 `maxTurns` 只是建议，不会暂停执行。
- 每轮文件历史在 `.hearth/file-history/turn-N/manifest.json`，含修改前后哈希、行差异和新建标记。`rewind_turn` 恢复上一个完成轮或指定轮，删除该轮新建文件，报告部分失败，并保留最近 100 轮清单。
- 旧的 `rewind` 仍可用于单快照；每轮快照仍通过检查点持久化。

## 基准适配

| 基准 | 衡量什么 | 适配器 |
|---|---|---|
| 内部 `hearth-coding` 套件 | 仓库导航、编辑、测试、多文件变更 | `scripts/bench/aci-bench.ts` |
| Aider Polyglot | 225 道练习、6 种语言、pass@2 与格式错误 | `scripts/bench/run-suite.ts` + 上游数据转换 |
| SWE-bench Verified | 500 个 Python issue，easy/hard 划分 | `scripts/bench/run-suite.ts` + Docker 补丁适配器 |
| Terminal-Bench 2.x | 89 个终端任务、16 类 | `scripts/bench/run-suite.ts` + Harbor 容器 |

公开适配器是通用 JSONL 套件运行器：每个任务指定工作区、提示词和可选测试命令。运行器复制工作区，调用与服务端相同的 `run-agent` 入口，执行测试命令，捕获 `git diff --binary`，写出含 `agentStatus`、`testExitCode`、`passed`、耗时和补丁的报告。容器编排留在 Harness 之外，保证跨基准结果可比较。

第一个里程碑只做 Harness：单测全绿，内部套件在同一模型下超过记录基线。公开基准需要 Docker / Linux，单独跟踪。

### 已测 ACI 基线

`scripts/bench/legacy-aci.ts` 对改动前工作树（`c6fbf41`）和新 Harness 跑同一组夹具任务，2026-11-19 结果：

| 能力 | 之前 | 之后 |
|---|---|---|
| 精确编辑 | pass | pass |
| CRLF + 缩进编辑 | fail | pass |
| 多编辑 | fail | pass |
| 模糊补丁上下文 | fail | pass |
| Java 搜索 | fail | pass |
| 写前读取保护 | 无 | pass |
| 后台 shell 超时 | 杀进程树 | 迁移会话 |
| `run_tests` / 完成门禁 | 缺失 | pass |
| 待办状态 | 缺失 | pass |
| 回退 | 缺失 | pass |
| 合计 | 3/10 | 10/10 |

报告在 `eval/aci/pre-change.json` 与 `eval/aci/post-change.json`。这些衡量 Harness，不是模型质量；模型基准仍需配置模型和 Docker。

### 无头运行器

```bash
npm run agent:run -- \
  --workspace /path/to/repo \
  --goal "修复 src/cart.ts 中失败的测试" \
  --out /tmp/hearth-run \
  --base-url https://api.example.com/v1 \
  --api-key "$HEARTH_MODEL_API_KEY" \
  --model example-model
```

运行器使用与服务端相同的编码提示词、工具、预算（默认无限）和完成门禁，因此基准适配器不必启动桌面应用。

## 提交策略

- 直接在 `main` 工作；不建 feature branch，不产生 merge commit。
- 一个提交只做一个逻辑变更。
- 提交标题与正文用英文，正文按 `Why / What / Test` 组织。
- 生成资产、日志和个人文件不提交。
