# Hearth OS 项目说明

<p align="center">
  <img src="docs/public/brand/hearth-os-logo.png" alt="Hearth OS" width="360">
</p>

<p align="center">
  <strong>可恢复、可审计、可复核的个人 Agent 运行时</strong><br>
  单用户 · 自托管 · 本地优先 · Apache-2.0
</p>

Hearth 是一个以任务为中心的个人 Agent 控制面：目标、执行器、权限、操作账本、检查点、产物和外部回执都留在本机。它不靠“模型说完成了”结案，而是靠可回看的运行证据结案。

**文档站：** <https://hearthproject.github.io/hearth-os/> · **源码文档入口：** [docs/](docs/) · **评测仓库与结果：** <https://hearthproject.github.io/hearth-eval/>

**运行时快照（2026-12-22）**

- **140 / 145** 个生产操作已结算，**5 个 unknown** 如实保留、不自动重放。
- **8 个崩溃注入边界 / 0 次重复副作用**，由运行时账本故障测试与 18 项长跑矩阵联合覆盖；另有真实 SIGKILL 演示。
- **24 个白盒场景（P0 14、P1 10，默认 72 次运行）**，报告为 scenario-report/1；评测题库、评分器与真实实验属于 hearth-eval，不在本仓状态快照里复制。

一条命令启动：

```bash
npm ci && npm run dev
```

打开 <http://127.0.0.1:5173>。生产式本机运行用 `npm run build && npm start`（<http://127.0.0.1:4317>）。

[![Hearth 架构](assets/Hearth-Architecture-Light.svg)](assets/Hearth-Architecture-Light.svg)

[![主机、Agent 与外部系统分层环境图](docs/public/evidence/host-agent-environment-map.png)](docs/public/evidence/host-agent-environment-map.png)

## 核心主张

| 主张 | 实现 | 证据 |
|---|---|---|
| **崩溃恢复** | `prepare → dispatch → settle` 操作账本；未结算操作在下一进程拒绝自动重放；HostKernel 阶段化恢复；检查点 + 事件回放 | `packages/agent-runtime/src/operations/`、`apps/server/src/scheduler/` |
| **执行模型** | 每个任务按只读 / 工作区可写 / 受信任 / 完全四档权限运行，默认工作区可写；审批模式只决定何时询问，不会提升档位。Hearth 工具层按档位限制目录与网络，但宿主进程仍无 OS 沙箱；后台 shell 进程持久化并在重启后标 `lost` | `packages/core/src/permissions.ts`、`apps/server/src/action-policy.ts`、`apps/server/src/background-tasks.ts` |
| **评测可复核** | OS 提供运行时证据与 `/api/eval/*` 桥接；题库、评分、统计和人工复核由 `hearth-eval` 维护 | [hearth-eval 结果](https://hearthproject.github.io/hearth-eval/results/) |

## 文档与证据

- [能力矩阵](docs/evidence/capability-matrix.md) — 每项运行时能力的代码位置、证据等级与留空。
- [补强完成审计（归档）](docs/archive/evidence/opinion-completion-2026-11-30.md) — G1–G7 的已完成项、证据与仍未执行项；文首附 2026-12-02 当前状态。
- [8 分钟演示](docs/guides/demo.md) — 离线崩溃/恢复/重放/评测。
- [运行时技术报告](docs/evidence/technical-report.md)、[持久执行](docs/architecture/system/durable-execution.md)、[Cassette 重放](docs/architecture/system/cassette-replay.md)。
- [评测仓库](https://github.com/hearthproject/hearth-eval) — case、实验、评分、复核与对比。
- [完整文档站](https://hearthproject.github.io/hearth-os/)。

**表述边界：** OS 仓不复制评测矩阵、pilot 或人工复核数字；这些结果只在 eval 站连同实验 ID、样本量和未完成项一起引用。历史 run 的产物已按保留策略清理，不用旧数据倒推 $/task。

## 评测边界

本仓负责运行时、单元/集成/契约测试、崩溃恢复矩阵、白盒场景（`scenarios/`）、Harbor installed-agent 适配与 bench fixture；`hearth-eval` 负责题库、holdout、评分器、实验编排、SQLite、控制台、人工复核、公开 benchmark 导入与外部 Agent 评测。两侧只通过 `@hearth/eval-contract` 的 v1 schema 和版本化 JSON/HTTP 通信，本仓不 import eval 源码，eval 也不 import 本仓源码。

```bash
npm run typecheck:scenarios   # 白盒场景类型检查
npm run scenario:report       # 运行 24 个白盒场景，输出 scenario-report/1
```

## 快速开始

要求 Node.js 22.13+（服务端使用内置 `node:sqlite`）。

```bash
git clone https://github.com/hearthproject/hearth-os.git
cd hearth-os
npm ci
npm run dev
```

在 **设置 → 模型** 创建模型档案，再到 **设置 → 执行器** 绑定。API Key 经本机 `.hearth/master.key` 以 AES-256-GCM 加密。离线自检不调用模型：

```bash
npm run first:run -- --fake
```

桌面版：`npm run tauri:build`，产物在 `release/`。详见 [Windows 桌面版](docs/architecture/product/desktop.md)。

## 插件与模式

工具、运行期工具工厂、模式、模型、执行器、提示词、路由、UI、触发器和工作流都由固定 generation 里的插件贡献；内核只保留事件账本、任务持久化、operation 账本、租约、审批、副作用与密钥。会话可以选标准模式（只使用已安装能力）或创造模式（用一句话改造 Hearth 自身，应用后自动回滚或续跑）；插件中心的「一句话创建能力」直接开一个创造模式会话，`plugin_customize.create` 只要求一句话与要交付的贡献，宿主补全计划字段并 probe，失败回滚、成功续跑。

- [插件运行时与 Generation](docs/architecture/system/plugin-runtime.md)
- [编写 Hearth 插件](docs/development/plugin-authoring.md)
- [插件 API 参考](docs/reference/plugin-api.md)
- [标准模式与创造模式](docs/architecture/product/creation-mode.md)

### 可安装的 runtime

`@hearth/agent-runtime` 可以打成 tarball 在另一个项目安装：

```bash
cd packages/agent-runtime && npm pack
# 另一个项目
npm install ./hearth-agent-runtime-0.9.1.tgz
node -e "import('@hearth/agent-runtime').then(m => console.log(m.createBuiltinTools().length))"
```

示例见 `packages/agent-runtime/examples/minimal.mjs`。包只含 runtime，不含 server/Web。

## 实时监控与并发测试

Hearth 内置 HTTP 指标（请求数、4xx/5xx、429 限流、延迟）以及服务端限流与并发保护。`deploy/observability/monitor` 提供一个零依赖的本地监控页面，可实时查看曲线、告警，并直接发起并发测试：

```bash
cd deploy/observability/monitor
node server.mjs
```

打开 <http://127.0.0.1:4330>（需先启动 Hearth，默认 `127.0.0.1:4317`）。

默认服务端限流：每秒 50 个请求、突发 100 个，超过返回 `429`；同时处理超过 64 个请求返回 `503`。可通过 `HEARTH_RATE_LIMIT_RPS`、`HEARTH_RATE_LIMIT_BURST`、`HEARTH_MAX_CONCURRENT_REQUESTS` 调整，设为 `0` 可关闭。`/api/health`、`/api/ready`、`/api/metrics/prometheus` 不受限。

Agent 任务同时运行上限为 3（`HEARTH_MAX_CONCURRENT_RUNS`），其余任务排队；排队超过 50 个（`HEARTH_MAX_QUEUED_TASKS`）时新建任务返回 `503`。

## 已知边界

- 自动更新签名、Authenticode、干净机安装/卸载未验收；安装包首次运行可能触发 SmartScreen。
- 没有内核级沙箱：档位约束经过 Hearth 工具层的目录与网络访问，但不能阻止主动绕过工具层的同用户进程。
- 后台 shell 不跨宿主重启恢复终端状态：重启统一标 `lost`，不向未核验的 PID 发信号。
- 微信入口只支持文字/语音转写入站，每轮最多 3 条出站；不是完整远程接管。
- PWA 壳与移动底部导航已存在，真机安装、系统推送和远程接管未验收。
- 邮件（SMTP/IMAP）已从产品移除；日历账户未接入。
- 评测 case 已迁到独立仓库；主仓库的测试不代表真实评测实验已经运行。
- 当前源码版本为 `0.9.1`，尚未发布；GitHub 最新 Release 仍是 `v0.9.0`。

## 验证

```bash
npm run version:check
npm run docs:constants:check
npm run docs:facts:check
npm run lint:filesize
npm run knip
npm run typecheck
npm test
npm run test:merge
npm run test:web
```

`npm test` 不跑需要真实 OS 资源的套件：真实 git clone/merge 在 `npm run test:merge`，崩溃/恢复矩阵在 `npm run test:longrun`。CI 会全部执行；测试通过不等于真实验收完成，逐项证据见[能力矩阵](docs/evidence/capability-matrix.md)。

运行时临时文件（备份快照、执行器探针、GitHub PR body/comment、onboarding 验证等）默认使用系统临时目录；可用 `HEARTH_TEMP_DIR` 覆盖到其他目录，目录不存在时自动创建。

## 运行时常量

下表由 `scripts/docs-constants.mjs` 从源码生成，CI 会检查漂移；不要手改。

<!-- BEGIN:CONSTANTS -->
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
<!-- END:CONSTANTS -->

## 许可

Apache-2.0。见 [LICENSE](LICENSE)。
