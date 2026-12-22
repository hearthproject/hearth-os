---
title: '可恢复 Agent 运行时技术报告'
description: 'Hearth OS 的任务链路、操作账本、持久执行与运行时证据。'
---

# 可恢复 Agent 运行时技术报告

版本：源码 `0.9.1`，尚未发布；GitHub 最新 Release 为 `v0.9.0`
日期：2026-12-22
范围：仅 `hearth-os` 运行时；评测题库、评分器、实验编排与人工复核属于 `hearth-eval`，不在本报告内。

## 摘要

Hearth 不是聊天应用，而是以任务为中心的执行控制面。它把一次 Agent 任务拆成可持久化的目标、租约、操作账本、检查点、产物和外部回执，并用同一套证据回答三个问题：

1. 失败后能不能接着做，而不是重放副作用？
2. 长程任务在几十步后还稳不稳？
3. 运行时证据能不能复核，还是只是一次性演示？

本报告覆盖系统设计、运行时已跑过的证据、明确的负结果和未完成项。核心结论是：**崩溃安全与证据链已在单元、集成、长跑故障注入和真实 `SIGKILL` 演示中形成闭环；账本、延迟工具和压缩的机制收益需要在 eval 侧实验中判断，本报告不作因果声明。**

## 1. 问题

多数 Agent 项目在演示阶段能完成一次任务，但在长期使用中会遇到四个追问：

- 模型调用超时或进程被杀后，下一次启动会不会把同一笔写操作再做一遍？
- 几十步以后，上下文、工具目录和错误恢复还受控吗？
- 失败现场能不能回看，还是只剩一个“失败了”？
- 执行器的权限边界在哪里，桌面与容器操作会不会越过用户授权？

Hearth 把这些问题的答案做成运行时原语，而不是事后补日志。

## 2. 系统

### 2.1 分层

```text
Web 控制面（React/Vite）
  ↓ REST + SSE
Fastify API + HostKernel（宿主租约、阶段化恢复）
  ↓
Scheduler（状态机、租约、重试、预算）
  ↓
Agent Runtime（工具循环、上下文、压缩、checkpoint）
  ↓
操作账本（prepare → dispatch → settle）
  ↓
工具层（shell / browser / desktop）—— 策略检查，无 OS 隔离
```

![主机、Agent 与外部系统分层环境图](/evidence/host-agent-environment-map.png)

单一事件日志（SQLite `events`）是界面状态的写权威；检查点是物化视图，损坏时按 `event_seq` 回放重建。单进程、单写者、单 SQLite 连接；`HostKernel` 用数据目录租约阻止第二个宿主写入。外部评测系统只通过版本化 HTTP 读取 OS 证据，不直接碰 OS SQLite。

### 2.2 操作账本

每个有副作用的工具调用经过三段：

- `prepare`：记录工具、参数摘要、目标资源。
- `dispatch`：标记“已意图发出”，写入 T1。
- `settle`：写入结果、回执或 `unknown`，写入 T2。

崩溃窗口决定恢复语义：

| 崩溃点 | 恢复行为 |
|---|---|
| prepare 前 | 未触碰工具，可安全重试 |
| dispatch 前 | T1 未提交，可安全重试 |
| T1 后、副作用前 | 标 `unknown`，拒绝自动重放 |
| 副作用后、T2 前 | 标 `unknown`，要求对账 |
| settle 后、进程重启 | 结果已持久，拒绝重放 |
| 超时/取消 | 记录 `unknown`，不假设未发生 |

`runtime-operations.test.ts` 覆盖 11 个场景，其中 8 个是崩溃/恢复点；每个都断言“不重复副作用”，而不是只断言异常类型。生产账本当前记录 140 settled / 5 unknown；unknown 不会被自动重放。

### 2.3 持久执行与恢复

任务、运行和执行尝试分开。任务表达用户要的结果，运行表达某一次真实尝试；工作单元同一时间只允许一个有效执行者，重新分配时防止旧执行者用迟到结果覆盖新状态，也不能重复产生外部动作。

事实记录只追加，不原地改写。每条记录带版本、关联关系和触发原因，任务状态、审批、产物和成本都是投影。大内容放在内容寻址 blob，记录只保存引用。升级必须兼容旧数据，重放不能产生外部副作用。

终态 run 输出 `run-evidence.json`，包含 manifest、时间分段、token 与成本字段。运行日志、trace、grader 结果和截图留在本机审计视图，不进入公开站。

### 2.4 上下文与工具面

- 上下文按任务预算组织，长材料先索引和检索，工具结果保留引用与摘要。
- 压缩有显式触发线、reserve 和 checkpoint；压缩事件写入事件日志，后续轮次从压缩后的上下文继续。
- 工具元数据集中登记参数、风险、副作用与超时；未登记工具在 lint 阶段失败。
- 工具检索默认 lexical + rerank，向量 lane 由调用方注入；选择事件写入 trace。
- 每个工具结果都进入统一 content parts，图片、PDF 与截图和文本共享同一条消息与压缩账本。

### 2.5 权限与策略边界

- 任务按只读 / 工作区 / 受信任 / 完全四档冻结权限，默认 `workspace` + `approvalMode=workspace` + `fullAccess=false`，没有网络主机时 `networkMode=deny`。
- `approvalMode=full` 只取消常规询问，不会把低权限档位提升为 `danger`；`read-only` / `workspace` 即使收到 `fullAccess=true` 也保持 `fullAccess=false`。`trusted` / `danger` 才拥有整盘文件能力，网络分别按 allowlist / open。
- 带显式档位的历史快照按原值继续运行；缺少档位的旧任务只有在同时带旧 `fullAccess=true` 与 `approvalMode=full` 时才兼容为 `danger`，其余任务采用工作区默认。
- `resolveTaskPermissions` 决定档位边界，`approvalMode` 单独决定要不要问；命令策略与动作策略是档位之上的二次闸门，运行中没有提权入口。
- Codex 把四档映射为 `read-only` / `workspace-write` / `danger-full-access`，联网另受任务网络模式控制；DeepSeek Harness 使用同一套执行器权限模式，planning 始终强制只读。
- `command-policy.ts` 在 spawn 前拒绝已知破坏性命令模式；`action-policy.ts` 仍可拒绝具体工具动作，拒绝即终态。
- 后台工具任务与外部副作用（GitHub 评论、PR、外部消息）仍进入 `ApprovalManager`；前台工具提示已移除。
- child env 白名单与 secret 过滤降低凭据泄漏面，但不阻止进程显式读取宿主文件。
- 执行器看不到长期原始凭据；凭据通过短期引用或代理注入。

### 2.6 评测桥接

OS 只暴露只读或受控的 eval bridge，不 import eval 源码：

- `GET /api/eval/health`
- `POST /api/eval/tasks`
- `GET /api/eval/tasks/:taskId`
- `POST /api/eval/tasks/:taskId/cancel`
- `GET /api/eval/tasks/:taskId/trace`
- `GET /api/eval/tasks/:taskId/artifacts`
- `POST /api/eval/judge`

所有响应带 `x-hearth-eval-bridge: 1.0.0`；health 额外返回 `bridgeVersion` 与端点清单。OS 不自动探测同级 eval 仓库，只有设置 `HEARTH_EVAL_REPO` 时才做跨仓 schema 比对。

## 3. 运行时证据

| 项目 | 结果 | 证据等级 |
|---|---|---|
| 操作账本 settled / unknown | 140 / 5 | 真实生产记录 |
| 崩溃点覆盖 | 8 个不同边界 | 单元/集成故障注入 |
| 长跑矩阵 | 18 项，含 6 个崩溃注入点 | `npm run test:longrun` |
| 真实 `SIGKILL` 演示 | 留下 `dispatched`，恢复标 `unknown`，重跑不执行工具 | `npm run demo:crash` |
| 白盒场景 | 24 个白盒场景（P0 14、P1 10，默认 72 次运行） | `npm run scenario:report`，报告 `scenario-report/1` |
| 场景证据 | 每次 run 写 `evidence.json` | 默认 `.hearth/scenario-runs/<timestamp>/` |
| 跨仓契约 | `contract:check` 与 nightly 哈希比对 | 需 `HEARTH_EVAL_REPO` 或跨仓任务 |
| 自动测试 | 单元、集成、契约、Web、场景与长跑分套通过 | 具体用例数随代码变化，以 CI 输出为准 |

### 3.1 白盒场景

`scenarios/manifest.json` 是唯一真源，当前 24 个白盒场景（P0 14、P1 10，默认 72 次运行）直接实例化 `apps/server/src` 的审批、委派、上下文、记忆、调度、本体和任务图服务，属于运行时仓库的白盒集成测试，不是评测控制面的代码。

运行使用内存或临时 SQLite、假用户、假偏好、假秘密和可控时钟，不读取真实账户或真实 `.hearth` 数据。每个场景声明 `id`、`title`、`mechanism`、`priority`、`fault`、`expectedInvariant`、`repeat` 和 `tags`；报告写入 `scenario-report/1` JSON，逐 run 证据按 `evidencePath` 保留。

### 3.2 长跑与崩溃注入

18 项长跑矩阵覆盖进程崩溃、网络中断、超时、重复投递、磁盘不足、外部服务限流或认证过期、设备离线、审批过期与缓存失效等故障。系统在这些情况下不一定成功，但必须诚实失败、可恢复且不重复产生副作用。

真实 `SIGKILL` 演示在 T1 后、T2 前杀进程，验证账本留下 `dispatched`、恢复标 `unknown`、重跑不执行工具。单个真实样本不能覆盖所有内核时序，因此仍保留确定性故障注入。

## 4. 负结果与已修复缺陷

1. **Docker 首次真跑失败。** 宿主 `PATH` 泄漏进容器导致 entrypoint 127；合同测试发现不了，真实容器才发现。修复后 Windows 2/2。
2. **Linux CI 暴露 uid 错配。** 容器默认 `node` 用户（uid 1000）写 runner 用户的 0700 临时工作区被拒，容器退出码仍是 0；改为 POSIX 宿主上传 `--user <uid>:<gid>` 后 Linux CI 2/2。合同测试替代不了真实容器。
3. **Windows shell 清理时序竞态。** 原实现先 `taskkill /T /F`，再异步枚举后代，清理返回后可能留下刚创建的子进程。改为先同步快照并自下而上终止已捕获后代，再调用 `taskkill /T /F`；隔离测试连续 3 次通过，主套随后全绿。
4. **历史压缩未真实触发。** 历史 OS 事件中 90 次 `runtime.compacted` end，90/90 `compacted:false`。修复显式 `compactTriggerTokens` 后，辅助实验在 32,768 窗口、8,000 触发线下产生 3 次和 5 次真实压缩；该实验只证明触发链有效，收益判断在 eval 侧。
5. **历史证据目录丢失。** 327/327 历史 `output_dir` 不存在；保留策略从新 run 才开始生效，旧数据不能做完整 failure taxonomy。

## 5. 限制

- 运行时证据主要来自一台 Windows 宿主；跨平台行为由 Node 单测覆盖，不覆盖所有桌面交互。
- 8 个崩溃点仍是确定性 hook；真实 `SIGKILL` 只有一个样本，不能证明所有内核时序。
- 没有 OS 级隔离：档位约束经过 Hearth 工具层的目录与网络访问，但不承诺阻止主动绕过工具层的同用户进程。
- 白盒场景使用假用户、假偏好、假秘密和可控时钟，证明运行时内部不变量，不等同端到端真实任务能力。
- 跨仓契约比对依赖 `HEARTH_EVAL_REPO` 或 nightly 任务；本地未设置时会跳过。
- 具体测试用例数随代码变化，不在文档中冻结；发布前以 CI 输出为准。

## 6. 复现

```bash
# OS 门禁
cd hearth-os
npm run version:check
npm run docs:constants:check
npm run typecheck
npm run typecheck:scenarios
npm test
npm run test:merge       # 真实 git clone/commit/merge 集成套件
npm run test:longrun     # 18 项长跑矩阵
npm run scenario:report  # 24 个白盒场景（默认 72 次运行）
npm run contract:check   # 需 HEARTH_EVAL_REPO

# 真实 SIGKILL 演示
npm run demo:crash
```

`npm test` 的主套不包含 vendored Tauri 依赖；测试通过不等于真实验收完成。

## 7. 效度边界

- **内部效度：** 崩溃点由确定性 hook 注入；真实 `SIGKILL` 只覆盖 T1 后、T2 前一个窗口。
- **外部效度：** 白盒场景是自建运行时场景，不替代公开 benchmark；跨仓评测结果必须标 subset 和样本量。
- **统计效度：** 运行时证据以不变量和故障注入为主，不把单次成功写成总体通过率。
- **结论效度：** 未执行项保留为未完成，不用 0 代替缺失，不用旧数据倒推新成本。机制收益、真实评测与人工复核的当前状态由 hearth-eval 文档站维护。

## 8. 下一步

1. 扩大真实 `SIGKILL` 窗口覆盖，补 settle 后、checkpoint 与 cleanup 阶段的真实杀进程样本。
2. 继续补工具元数据、审批拒绝路径与长程任务的回归用例；新增能力必须同时带失败路径和恢复路径。
3. 让场景报告与 eval 导入保持 schema 兼容，新增场景先更新 manifest 与 `scenario-report/1`，再跑跨仓契约。
