# Hearth OS 项目说明

<p align="center">
  <img src="docs/public/brand/hearth-os-logo.png" alt="Hearth OS" width="360">
</p>

<p align="center">
  <strong>可恢复、可审计、可复核的个人 Agent 运行时</strong><br>
  单用户 · 自托管 · 本地优先 · Apache-2.0
</p>

Hearth 是一个以任务为中心的个人 Agent 控制面：目标、执行器、权限、操作账本、检查点、产物和外部回执都留在本机。它不靠“模型说完成了”结案，而是靠可回看的运行证据结案。

**当前结果快照（2026-12-03）**

- **140 / 145** 个生产操作已结算，**5 个 unknown** 如实保留、不自动重放。
- **8 个崩溃注入边界 / 0 次重复副作用**，由运行时账本故障测试与 18 项长跑矩阵联合覆盖（prepare、dispatch 前/后、工具执行中、settle 前/后、checkpoint、cleanup）；另有真实 `SIGKILL` 演示。
- **120 / 120** 次当前代码真实消融运行已完成：86 passed、10 failed、24 needs_review。RQ1 账本收益不确定，RQ2 延迟工具是负结果，RQ3 压缩没有真实触发。

另有 **71 道评测题**（18 道长程）与 Terminal-Bench 2.1 pilot。Hearth official-flow 为 **8/10**，条件兼容复跑后形成 **10/10 compatibility aggregate**；Codex 参考兼容子集为 **5/5**。这些不是官方全量榜单分数。

历史 Native smoke 的 `CODE-01@3`、`DOC-01@2`、`CAL-02@1` 均以 passed / 100 通过。2026-12-03 的同 provider 三题三重复得到 **3 passed / 4 failed / 2 needs_review**，strict **3/9**、resolved **3/7**。Desktop 五题两重复为 **2 passed / 7 failed / 1 needs_review**，strict **2/10**、resolved **2/9**。两条 `LONG-STRESS-01` 真实计算轨迹分别执行 746,424 ms 和 748,184 ms，均为 `needs_review`、objective 与 judge 100。

受控压缩 6 对实验没有显示通过率收益。诊断 Agent 在 5 个有效已知根因样本上为 80% 原始 primary-cause accuracy、25/25 有效证据引用。官方 Codex 五题新尝试被 Harbor 安装阶段的 timeout 与 apt 网络错误阻断，没有有效 reward。详细结果见 [本机评测执行结果](docs/reports/on-machine-evaluation-2026-12-03.md)。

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
| **执行隔离** | Windows AppContainer（文件/进程/网络）、Docker 沙箱（只读 rootfs、cap-drop、pids/memory/cpu 限制）、ConPTY 后台进程 | `apps/native/`、`apps/server/src/sandbox/` |
| **评测可复核** | 每次 run 落 5 个证据文件；时间分段、cached/reasoning token、USD 成本；resolved 分母 + Wilson + paired bootstrap | `hearth-eval` 仓库 |

## 文档与证据

- [能力矩阵](docs/evidence/capability-matrix.md) — 每项能力的代码位置、证据等级与留空。
- [补强完成审计](docs/evidence/opinion-completion-2026-11-30.md) — G1–G7 的已完成项、证据与仍未执行项；文首附 2026-12-02 当前状态。
- [8 分钟演示](docs/guides/八分钟离线演示.md) — 离线崩溃/恢复/重放/评测。
- [技术报告](docs/reports/durable-execution.md)、[Cassette 重放](docs/reports/cassette-replay.md)。
- [评测仓库](https://github.com/hearthproject/hearth-eval) — case、实验、评分、复核与对比。
- [完整文档站](https://hearthproject.github.io/hearth-os/)。

**表述边界：** 当前矩阵与 pilot 可以引用，但只有单网关、单模型和小样本；没有 ≥30 条人工复核时不报 judge-human κ；历史 run 的产物已按保留策略清理，不用旧数据倒推 $/task。

## 评测边界

本仓负责运行时、单元/集成/契约测试、崩溃恢复矩阵、白盒场景（`scenarios/`）、Harbor installed-agent 适配与 bench fixture；`hearth-eval` 负责题库、holdout、评分器、实验编排、SQLite、控制台、人工复核、公开 benchmark 导入与外部 Agent 评测。两侧只通过 `@hearth/eval-contract` 的 v1 schema 和版本化 JSON/HTTP 通信，本仓不 import eval 源码，eval 也不 import 本仓源码。

```bash
npm run typecheck:scenarios   # 白盒场景类型检查
npm run scenario:report       # 运行 25 个场景，输出 scenario-report/1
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

桌面版：`npm run tauri:build`，产物在 `release/`。详见 [桌面设计](docs/design/desktop.md)。

### 可安装的 runtime

`@hearth/agent-runtime` 可以打成 tarball 在另一个项目安装：

```bash
cd packages/agent-runtime && npm pack
# 另一个项目
npm install ./hearth-agent-runtime-0.9.0.tgz
node -e "import('@hearth/agent-runtime').then(m => console.log(m.createBuiltinTools().length))"
```

示例见 `packages/agent-runtime/examples/minimal.mjs`。包只含 runtime，不含 server/Web。

## 已知边界

- 自动更新签名、Authenticode、干净机安装/卸载未验收；安装包首次运行可能触发 SmartScreen。
- Windows 沙箱的 `open` 网络模式只表示允许出网，不支持域级白名单；声明 `networkHosts` 会 fail-closed。
- 后台 shell/PTY 不跨宿主重启恢复终端状态：重启统一标 `lost` 并清理孤儿进程树。
- 微信入口只支持文字/语音转写入站，每轮最多 3 条出站；不是完整远程接管。
- PWA 壳与移动底部导航已存在，真机安装、系统推送和远程接管未验收。
- 邮件（SMTP/IMAP）已从产品移除；日历账户未接入。
- 评测 case 已迁到独立仓库；主仓库的测试不代表真实评测实验已经运行。
- 这是 `0.9.0` 预发布版本，不是 v1.0。

## 验证

```bash
npm run version:check
npm run docs:constants:check
npm run lint:filesize
npm run knip
npm run typecheck
npm test
npm run test:merge
npm run test:web
```

`npm test` 不跑需要真实 OS 资源的套件：Windows ConPTY 在 `npm run test:sandbox`，真实 git clone/merge 在 `npm run test:merge`，崩溃/恢复矩阵在 `npm run test:longrun`。CI 会全部执行；测试通过不等于真实验收完成，逐项证据见[能力矩阵](docs/evidence/capability-matrix.md)。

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
<!-- END:CONSTANTS -->

## 许可

Apache-2.0。见 [LICENSE](LICENSE)。
