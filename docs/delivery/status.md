---
title: "当前交付状态"
description: "2026-11-30 的代码、自动测试、构建和明确留空项。"
outline: [2, 3]
---

# 当前交付状态

核对日期：2026-11-30，目标版本 `0.9.0`（预发布）。本文只写当前 `main` 代码和本机能复现的事实，不把页面存在当成闭环，也不把历史计划当成现状。

> 阶段二至六的路线页是历史计划，部分描述已被当前范围收缩取代。当前范围以本文和[2026-11 验收报告](/delivery/acceptance-2026-11)为准。
>
> 0.4.0 重新引入目标模式；0.5.0 新增计划模式；0.7–0.9 完成桌面拖拽与多标签预览、微信 IM 文本入口、单 Agent/团队双模式与执行器原生团队。当前实例不设预算、轮次、时间、调用次数、文件产物和权限上限。设计见[计划模式](/design/plans)、[目标模式](/design/goals)与[执行器原生团队模式](/design/executor-team-modes)。

## 这一版做了什么

- **Harness 六项能力：** 统一证据契约与产物 Provenance、Runtime Cassette Replay 与 Checkpoint Fork、生产/评测共用 Verifier、Policy as Code、真实 USD 成本与质量感知降级、Harness / Context Policy Lab。
- **工具与检索：** 31 个内置工具登记 effect / idempotency / resources / approval / audited；参数修复与 schema coercion；CJK 感知的统一 token 估算与 provider usage 锚点；Anthropic / OpenAI prompt cache；BM25-lite 工具检索并写 `tool.selection` 事件；资料库 HNSW 索引与记忆混合召回（RRF + 衰减 + 冲突检测）。
- **计划、目标与团队：** 计划模式只读规划、显式批准后执行；目标模式绑定锚点任务并独立验收；会话级单 Agent / 团队开关，Native 由 Hearth 编排只读成员，Codex 使用原生 multi-agent，DSH 使用原生 Team，能力不足时显式降级并保留 `degraded` 原因。
- **结构治理：** Wave 8 把 `app`、`scheduler`、`eventlog`、`core`、`agent-runtime`、`ChatPage` 拆成按域模块；`check-file-size` 债务清单清空，核心文件均 <1500 行；knip 清零。
- **单一事实源：** 服务端不再写 JSONL journal，消息、工具结算、检查点和 run 边界统一写入 SQLite `events`（schema v45）；checkpoint 文件是物化视图，损坏时从事件按 `event_seq` 回放重建。
- **宿主生命周期：** `HostKernel` 持有数据目录的唯一租约，按 `lease → store → operations → runs → tasks → background → ready` 推进；恢复完成前 `/api/ready` 返回 503，任务写路由返回 `HOST_NOT_READY`。
- **Windows 原生沙箱：** `hearth-native.exe` 用 AppContainer package SID、workspace/temp ACL、kill-on-close Job Object 和父进程 watchdog 启动子进程；网络只支持 `deny | open`，声明域名白名单或 helper 缺失时 fail-closed。
- **交互式 shell 与后台进程：** `shell` 支持 `pty: true` 与 `cols` / `rows`，经 ConPTY 在 AppContainer 内运行；`shell_input` / `shell_resize` 可输入与调整；每个会话写入 SQLite `background_processes`，重启时按 PID + 创建时间判定，活的杀进程树、复用的只标 `lost`。
- **证据与回收：** 证据独立写入 `<DATA_DIR>/evidence.sqlite` 与内容寻址 blob；每个终态 run 输出 `run-evidence.json`；`npm run storage:prune` 预演式回收旧 run 与未引用工具输出。
- **界面与入口：** 任务列表、任务详情和“需要你”收件箱页面已下线，执行轨迹改为对话内联运行卡；主导航为聊天、资料库，交接在资料库页头，邮件/定时任务/连接收在“更多”；微信 IM 只接受文字与语音转写。
- **数据与发布：** 轨迹导出 CLI `npm run data:export` 输出脱敏 SFT/DPO JSONL；0.9.0 安装包与便携 zip 已构建，静默安装验收记录见[安装验收](/releases/install-acceptance)。

## 自动验证

| 项目 | 命令 | 结果 |
|---|---|---|
| 版本一致 | `npm run version:check` | 0.9.0：7 个 workspace + Cargo + Tauri + lockfile |
| 类型检查 | `npm run typecheck` | 0 错误 |
| 单元/集成测试 | `npm test` | 195 个测试文件（194 通过、1 跳过）、1428 个用例（1411 通过、17 跳过）；本轮另有一次 vitest worker RPC 超时抖动，未产生用例失败 |
| 长跑矩阵 | `npm run test:longrun` | 最近记录 18/18 通过（本文未重新跑） |
| Web 构建 | `npm run build` | 通过（主入口 JS 559.94 kB、CSS 225.25 kB） |
| 文档构建 | `npm run docs:build` | 通过 |
| 首跑离线自检 | `npm run first:run -- --fake` | 最近记录通过（只验证脚本与任务链路，不代表模型可用） |
| 0.9.0 安装包 | `npm run release:build` | `release/0.9.0`：安装包 30.3 MiB、便携 zip 46.6 MiB；11-30 重建安装包 36.7 MiB，`/S` 静默安装 exit 0 |
| Windows 沙箱 | `npm run test:sandbox` | 最近记录 12 项真实测试：越界写、只读、junction 逃逸、密钥过滤、网络拒绝、PTY 与 Job 关闭 |

> 说明：Windows 本地跑 `npm test` 时，worktrees/subagents/沙箱等真实进程测试较慢；`vitest.config.ts` 将单测超时设为 20 秒、hook 超时设为 30 秒。上表为本轮在本机 `main` 工作树上实际复跑的结果；标注“最近记录”的项目沿用上一轮验证，未在本次重跑。0.2.0 与 0.3.x 的验收快照仍保留在 [2026-11 验收报告](/delivery/acceptance-2026-11)，作为历史记录不再改写。

## 仍然明确留空

- **真实模型跑分未做：** 所有 benchmark 数字来自 synthetic fixture 或 fake model，能力矩阵统一标 `real_run_pending`；真实 provider 通过率不可引用。
- **自动更新签名未发布：** 仓库没有更新签名私钥、公钥和发布地址；0.9.0 安装包不包含自动更新产物。
- **Windows 代码签名未处理：** 没有 Authenticode 证书，安装包首次运行可能触发 SmartScreen。
- **干净机安装/卸载未验收：** 0.9.0 已在开发机完成静默安装与文件版本核对，但未在全新 Windows 用户环境执行卸载、旧版本升级和企业策略检查。
- **真实模型首跑未验收：** 仍取决于本机模型配置和供应商权限；没有可用 key 时只能用 `first:run --fake` 验证脚本自身。
- **日常 Chrome 扩展桥未实现：** 目前使用独立 Chrome profile，首次需要在该 profile 里登录站点；Chrome 136+ 默认 profile 禁止远程调试。
- **真实账户未验收：** 微信 iLink 之外的飞书租户、SMTP/IMAP 账户（邮件已移出产品）、桌面设备仍只有代码和本地测试闭环。
- **长期崩溃恢复未做真实演练：** 18 个崩溃点由自动化长跑矩阵覆盖，但没有数周真实使用中的断电、蓝屏和强制结束进程记录。
- **清理覆盖面有限：** cleanup 目前对已登记 shell 进程执行真实终止；subagent/worktree/browser 等资源暂无清理 handler 时会明确记 `failed` 并留下原因。
- **跨机 Worker 未跑真实部署：** registry 为单进程内存，HTTP 远程客户端已实现并有测试，但没有跨机部署记录。

## 已移出当前范围

- 任务列表、任务详情和“需要你”收件箱页面；
- 任务模板系统；
- 邮件（SMTP/IMAP/本地发件箱）整套能力；
- 主动服务、注意力预算、常驻意图和预置动作集群；
- 方法学习与任务绑定；
- 多设备同步、远程节点和执行器插件市场。

这些能力如重新引入，需要单独设计和验收，不能从历史文档直接推断为“已可用”。
