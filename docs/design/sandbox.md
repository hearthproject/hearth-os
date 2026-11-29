# Native Harness 沙箱

本文说明 Hearth native executor 实际落地的执行边界。未实现的隔离能力在这里写清楚，不用“目标愿景”冒充现状。

## 0. 当前实现状态（2026-11-29）

- 所有平台默认 `HEARTH_NATIVE_SANDBOX=enforce`。Linux 使用 Docker provider；Windows 使用 `hearth-native.exe` AppContainer provider；macOS 没有内核后端时 fail-closed。
- `HEARTH_NATIVE_SANDBOX=off` 或 `danger-full-access` 是 break-glass：必须同时设置 `HEARTH_ALLOW_UNSANDBOXED=1`，否则拒绝启动；降级会写 `sandbox.unavailable` 审计。
- 只有任务需要 `shell`、`run_tests` 或 `diagnostics` 时才准备沙箱；没有这些工具就不启动 helper/容器。
- 审批与沙箱是两件事：`approvalMode` 决定工具是否要问，`sandboxMode` 决定命令被怎样隔离；`profile=danger` 才会同时放开两者。
- Windows 后端是自研 `hearth-native.exe`（`apps/native/hearth-native.cs` 由系统 `csc.exe` 编译），不依赖第三方 Node ACL runner。
- Linux 后端是每命令一个 `docker run --rm --init` 容器，默认镜像 `node:22-bookworm-slim`；不自动 `docker pull`，镜像缺失直接失败。
- allowlist 网络通过本机 HTTP CONNECT 代理实现：容器/AppContainer 获得 `HTTPS_PROXY`/`HTTP_PROXY`，代理只放行任务 `networkHosts` 中的域名。没有代理时 allowlist 直接 fail-closed，不会退化成 open。
- 每次沙箱选择、降级、拒绝或 runner 失败都会写 `<outDir>/.hearth/sandbox/audit.jsonl`，并产生 `sandbox.selected` / `sandbox.unavailable` / `sandbox.denied` / `sandbox.runner_failure` 进度事件。

## 1. 威胁模型

完整资产、信任边界与剩余风险见 [`docs/security/threat-model.md`](../security/threat-model.md)。

### 1.1 要防的

- 不可信仓库内容（README、issue、网页、依赖脚本）诱导模型执行越界写入或删除；
- 模型误操作破坏用户主目录、系统目录、其他项目；
- 子进程读取并外传 Hearth 进程环境中的凭据；
- 默认配置把普通任务静默提升为完全权限；
- native 作为回退链最后一站时成为约束最弱的一支。

### 1.2 不承诺的

- **强隔离**：AppContainer 不是虚拟机；Docker 容器共享宿主内核，Docker daemon 本身是 root-equivalent。
- **读取机密性**：系统目录、安装目录和显式 `--read` 根仍可读；不隐藏其他进程。
- **网络层强制**：allowlist 是合作式 HTTP(S) 代理，不是内核/网络策略。恶意程序可以绕过 `HTTPS_PROXY` 直连 IP，除非使用外部网络策略。
- **完整回滚**：非 git 任务的 shell 删除不保证可恢复；git worktree 依靠 checkpoint 与逐轮快照。
- **绝对安全**：字符串命令策略只降低误操作概率，不是安全边界。
- **macOS 原生隔离**：当前没有后端，只能显式 break-glass 后无沙箱运行。

## 2. 权限档位与沙箱模式

| Profile | sandboxMode | approvalMode | networkMode | fullAccess |
| --- | --- | --- | --- | --- |
| `read-only` | `read-only` | `necessary` | `deny` | false |
| `workspace`（默认） | `workspace-write` | `workspace` | `deny` | false |
| `trusted` | `workspace-write` | `workspace` | `allowlist` | false |
| `danger` | `danger-full-access` | `full` | `open` | true |

- 新任务默认 `workspace`；没有 profile 的旧任务也按 `workspace` 解释，不会因为字段缺失变成完全权限。
- 安全档位不能通过显式 `sandboxMode=danger-full-access` 或 `approvalMode=full` 越级；`resolveTaskPermissions` 会夹回档位默认值。
- `danger` 只能由用户显式提权。UI 要求先到 `trusted`、再确认 danger；API 要求 `confirmation` 等于 task id 且 `acknowledgeDanger=true`。
- 提权写入 `task.permissions.elevated` 事件（from/to、原因、操作者、时间），运行中的任务拒绝改权限。

### 2.1 沙箱模式

| 模式 | 含义 | Windows | Linux Docker |
| --- | --- | --- | --- |
| `read-only` | 禁止写工作区 | workspace ACE 只给 `(OI)(CI)RX`；temp 可写 | workspace bind mount `readonly`；rootfs `--read-only` |
| `workspace-write` | 只允许任务工作区 + 私有 temp + 显式写根 | workspace 给 `(OI)(CI)M`，额外写根逐个 `--write` | workspace/temp bind mount 可写；rootfs 只读 |
| `danger-full-access` | 不包装 | 仅 break-glass | 仅 break-glass |

## 3. 架构

```text
native-executor
  -> resolveSandboxPolicy()            # workspace / outDir / temp / read roots
  -> AgentToolContext.sandbox          # SandboxRuntime { provider, policy }
  -> shell-session.confine(exact argv)
  -> WindowsNativeSandboxProvider      # Windows: argv 契约 + probe
     -> hearth-native.exe sandbox|pty  # AppContainer、ACL、Job、watchdog
  -> DockerSandboxProvider             # Linux: 每命令一个容器
     -> docker run --rm --init ...     # cap-drop、pids、memory、cpus、tmpfs
```

`resolveSandboxPolicy` 的 `workspaceRoot` 以任务实际可写的共同根为准：worktree 与 `outDir` 分离时取二者最近公共祖先（且必须在 `HEARTH_ROOT` 内）；否则回退到项目根。`tempRoot` 固定放在系统 temp 下的 `hearth-sandbox/<taskId>`，与 workspace 不相交。

### 3.1 Windows AppContainer

helper 的四个子命令：

- `sandbox`：创建或复用 AppContainer package SID；只给 workspace、私有 temp、显式 `--read` / `--write` 根授权；用 `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES` 在 AppContainer 中启动子进程；子进程加入 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 的 Job Object；父进程 watchdog 每 500ms 检查 `--parent-pid`，父死即 `TerminateJobObject`。
- `pty`：与 `sandbox` 相同的 AppContainer、ACL 和 Job 约束，但通过 `CreatePseudoConsole` 分配交互式控制台；stdin/stdout 是 ConPTY 原始字节流。
- `process-info`：返回 PID 与进程创建时间，供宿主租约和后台进程注册表判断 PID 复用。
- `lease`：`Global\Hearth.Host.<name>` named mutex，用于单实例宿主租约。

### 3.2 Linux Docker

- `docker run --rm --init -i`，命令结束容器即销毁；工作区外的宿主状态不保留。
- `--cap-drop ALL`、`--security-opt no-new-privileges`、`--pids-limit 256`、`--memory 2g`、`--cpus 2`。
- `--read-only` rootfs，`/tmp` 与 `/run` 使用受限 tmpfs，`/workspace` 与 `/hearth/tmp` 是显式 bind mount。
- `--network none` 为默认；allowlist/open 使用 `bridge`，allowlist 额外注入 loopback 代理。
- cwd 必须位于 workspace 内，容器内映射为 `/workspace/<relative>`。
- 镜像、docker 路径、只读 rootfs、cpus、内存、pids 均可通过 `HEARTH_*` 环境变量覆盖；只对 operator 生效。

### 3.3 child env

白名单保留 `PATH`/`SystemRoot` 等启动变量，过滤 `*_API_KEY`、`TOKEN`、`SECRET`、`PASSWORD`、`HEARTH_*`、`NODE_OPTIONS`、`PYTHONPATH`、`LD_PRELOAD`、`DYLD_INSERT_LIBRARIES`、`GIT_SSH_COMMAND`、`BASH_ENV` 等；`TMP`/`TEMP` 指向私有 temp，包管理器 cache 指向 workspace 内 `.hearth/sandbox/cache`。allowlist 的代理变量由宿主在 policy 生成后注入，不经过模型。

## 4. 失败语义

| 错误 | 行为 |
| --- | --- |
| `SANDBOX_UNAVAILABLE` | 不 spawn；任务失败，写审计与 `sandbox.unavailable` |
| `SANDBOX_UNSUPPORTED_POLICY` | 不 spawn；提示缩小范围或改用 break-glass |
| runner failure（`sandbox-error:` / exit 127） | 归类沙箱故障，不和命令失败混淆 |
| `Access is denied` / `EPERM` / `EACCES` | 归类沙箱拒绝，保留 stderr，工具结果带 `SANDBOX_DENIED` 标记 |
| allowlist 无代理 | 直接失败，不退化为 open |

## 5. 测试

- `apps/server/src/sandbox/conformance.test.ts`：8 个跨平台场景（默认断网、只读挂载、workspace/temp 挂载、cap-drop、cwd 逃逸、无代理 allowlist fail-closed、代理 allowlist、danger 显式 no-policy）。
- `apps/server/src/sandbox/docker-sandbox.test.ts`：argv 契约、PATH 继承、proxy 注入、镜像 probe、不自动 pull。
- `apps/server/src/sandbox/egress-proxy.test.ts`：允许/拒绝 HTTP 转发、代理复用。
- `apps/server/src/windows-native-sandbox.test.ts`：真实 AppContainer 写入、只读、junction 逃逸、env 过滤、网络、Job kill、ConPTY。
- `packages/core/src/permissions.test.ts`：默认 workspace、安全档位不可越级、旧任务不升级。
- `apps/server/src/app.test.ts`：提权确认、danger 二次确认、审计事件。

全量 `npm test` 与 `npm run typecheck` 覆盖沙箱与审批的组合路径。

## 6. 已知边界

- Windows AppContainer 是 `partial`：读取、网络和进程可见性都不是强隔离；硬链接可 alias；其他 AppContainer 工具 ACL 过的树可能不可读。
- workspace 根会留下 standing ACE（跨 session 复用缓存）；只应在 task worktree 上使用，非 git 项目需显式提示。
- 需要 caller-owned 目录；OneDrive、网络共享或企业策略目录可能失败。
- 非 git 项目的 `shell` 删除没有文件历史覆盖；不承诺完整回滚。
- worktree 与 task `outDir` 分属 `.hearth/workspaces` 下两个兄弟目录时，共同根是 `.hearth/workspaces`，shell 理论上可写同级其他任务目录；这是为同时覆盖 worktree 与 out 做的折中。
- allowlist 依赖客户端遵守 `HTTPS_PROXY`。恶意脚本可直连 IP 绕过；需要强网络隔离时应使用外部 egress firewall、独立网络命名空间或云沙箱。
- Docker provider 需要可用的 Docker daemon；daemon 是高权限组件，不应把不可信用户直接放进 `docker` 组。
- PTY 会话不跨宿主重启恢复；重启时统一标记 `lost` 并清理孤儿进程树。
- 没有 macOS 后端；`enforce` 会直接失败，只有 break-glass 才能运行。
