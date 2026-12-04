---
title: 'Hearth 威胁模型：原生沙箱与宿主边界'
---

# Hearth 威胁模型：原生沙箱与宿主边界

版本：2026-11-29。范围是 Hearth OS 本机执行面，不覆盖云部署、第三方模型供应商内部实现或多租户隔离。

## 1. 资产

| 资产 | 为什么重要 |
| --- | --- |
| 用户主目录、系统目录、其他项目 | 一条误命令就可能造成不可逆删除或凭据泄露 |
| 任务工作区与交付物 | 模型应只改动任务范围内的文件 |
| 模型/浏览器/Registry 凭据 | 子进程不应继承宿主环境中的 secret |
| 审批与审计记录 | 用户必须能解释“谁在何时放开了什么权限” |
| 任务租约与 checkpoint | 伪造恢复引用会绕过权限变更检查 |

## 2. 信任边界

```text
用户 / 本地 operator         —— 唯一可以显式提权的人
  ↓ 创建任务、选择 profile、审批
Hearth 宿主进程              —— 可信；持有凭据、store、scheduler
  ↓ 受限 argv / policy
沙箱后端（AppContainer/Docker）—— 半可信执行边界
  ↓ 不可信命令
仓库内容、网页、issue、依赖脚本 —— 不可信输入
```

- 模型输出永远当作不可信输入；它不能自行把 profile 改成 `danger`。
- `networkHosts`、工作区路径、命令 argv 都经过宿主重组，不直接拼接 shell 字符串给沙箱。
- 外部副作用（GitHub 评论、PR、发外部消息）走 approval/effect ledger，不属于沙箱内的“本地执行”。

## 3. 威胁与缓解

| # | 威胁 | 缓解 | 验证 |
| --- | --- | --- | --- |
| T1 | 普通任务默认完全权限，误删主目录 | 新任务默认 `workspace`；旧任务缺 profile 也按 `workspace`；安全档位不能请求 danger sandbox | `permissions.test.ts`、`service.test.ts`、`app.test.ts` |
| T2 | 模型通过工具参数把 sandboxMode 改成 `danger-full-access` | `resolveTaskPermissions` 夹回档位默认；`nativePermissionsFor` 不再强制 full | `permissions.test.ts`、`executor-adapter.test.ts` |
| T3 | 命令逃出工作区写文件 | cwd 必须在 workspace 内；Docker 只 bind workspace/temp，rootfs 只读；Windows ACL 只授权 workspace/temp | 8 场景 conformance、Windows junction 测试 |
| T4 | 子进程读取宿主 API key 外传 | child env 白名单 + secret 正则过滤 + `HEARTH_*` 过滤 | `windows-native-sandbox.test.ts`、`sandbox` 单测 |
| T5 | 命令直接访问任意网络 | 默认 `--network none`；allowlist 注入 loopback 代理并拒绝非白名单 CONNECT；open 才给 bridge/allow | conformance、egress proxy 测试 |
| T6 | 恶意程序绕过 allowlist 代理直连 IP | 已知剩余风险；代理是合作式，不是网络层策略。需要外部 egress firewall | 文档明示，不作为强保证 |
| T7 | 提权被静默执行、无法追责 | 提权要求 task id 确认；danger 需二次 ack；写 `task.permissions.elevated` 事件 | `app.test.ts` |
| T8 | 运行中改权限导致沙箱与审批不一致 | 运行中的任务拒绝提权；新权限下一次运行生效 | `app.test.ts` |
| T9 | 沙箱不可用时静默退回完全权限 | 所有平台默认 `enforce`；`off` 必须 `HEARTH_ALLOW_UNSANDBOXED=1`；降级写审计 | `native-executor` fail-closed、conformance |
| T10 | 只读任务通过 shell 改工作区 | read-only profile 使用 read-only 沙箱；Docker workspace mount `readonly`；Windows ACL `RX` | conformance、Windows read-only 测试 |

## 4. 权限提升流程

1. 默认 `workspace`。需要域名访问时先提升到 `trusted`，并至少提供一个 `networkHosts` 域名。
2. `trusted` 运行一次并核对审计；确认无越界后再提升到 `danger`。
3. `danger` 必须 `acknowledgeDanger=true`，UI 还要求勾选风险确认。
4. 每次提升写入 `from`/`to`/`reason`/`approvedBy=operator`/`approvedAt`，可在任务安全面板回看最近 5 条。
5. 运行中的任务不能提权；必须先暂停或取消。

## 5. 剩余风险与不承诺

- **Docker daemon 是 root-equivalent**：能访问 Docker socket 的用户本身就能逃逸容器。Hearth 只约束容器内命令，不约束 daemon 管理者。
- **合作式 allowlist**：`HTTPS_PROXY` 只对遵守代理的程序有效；恶意脚本可 raw socket 直连。需要强隔离时使用外部网络策略或独立 VM。
- **Windows AppContainer 是 partial**：读取、网络、进程可见性不是强隔离；硬链接和预授权 ACL 树可能带来边界模糊。
- **共享工作区缓存**：workspace 内 `.hearth/sandbox/cache` 可能被后续任务复用；任务间不是强 tenant 隔离。
- **没有 macOS 后端**：只能显式 break-glass。
- **审计是本地 append-only 文件/事件**：能防误操作与事后追责，不能防拥有宿主文件权限的攻击者篡改。
- **不覆盖供应链**：`docker pull` 的镜像、npm/pip 依赖本身是否可信，不在本模型内。

## 6. 安全测试清单

- `packages/core/src/permissions.test.ts`：默认 workspace、旧任务不升级、安全档位不可越级。
- `apps/server/src/sandbox/conformance.test.ts`：8 个跨平台场景。
- `apps/server/src/sandbox/docker-sandbox.test.ts`：容器 argv、cwd 逃逸、allowlist fail-closed、镜像 probe。
- `apps/server/src/sandbox/egress-proxy.test.ts`：白名单转发与拒绝。
- `apps/server/src/windows-native-sandbox.test.ts`：真实 AppContainer 边界。
- `apps/server/src/app.test.ts`：提权确认、danger ack、审计事件。
- `apps/server/src/background-tools.test.ts`：非完全权限任务的后台工具审批门。

## 7. 事件响应

1. 立即把任务 profile 降回 `workspace` 或取消任务；运行中先 cancel。
2. 检查 `<outDir>/.hearth/sandbox/audit.jsonl` 与 `task.permissions.elevated` 事件。
3. 若发生凭据泄露，轮换对应 key；Hearth 不保存子进程环境中的第三方 secret。
4. 若发生宿主级破坏，使用 git/worktree checkpoint 恢复；非 git 目录不承诺完整回滚。

