---
title: 'Hearth 威胁模型：四档权限下的宿主边界'
---

# Hearth 威胁模型：四档权限下的宿主边界

版本：2026-12-04。范围是 Hearth OS 本机执行面，不覆盖云部署、第三方模型供应商内部实现或多租户隔离。

## 1. 资产

| 资产 | 为什么重要 |
| --- | --- |
| 用户主目录、系统目录、其他项目 | 一条误命令就可能造成不可逆删除或凭据泄露 |
| 任务工作区与交付物 | 模型应只改动任务范围内的文件；文件工具按档位和 roots 收口，宿主仍无通用 OS 沙箱 |
| 模型/浏览器/Registry 凭据 | 子进程不应继承宿主环境中的 secret |
| 审批与审计记录 | 用户必须能解释后台动作与外部副作用是谁放开的 |
| 任务租约与 checkpoint | 伪造恢复引用会绕过持久执行的状态检查 |

## 2. 信任边界

```text
用户 / 本地 operator         —— 唯一可信的决策者
  ↓ 创建任务、取消任务、处理后台审批
Hearth 宿主进程              —— 可信；持有凭据、store、scheduler
  ↓ 策略检查（命令 / 动作 / 外部 effect）
工具进程（shell、浏览器、桌面）—— 与宿主同权限，无 OS 隔离
  ↓ 不可信命令与输入
仓库内容、网页、issue、依赖脚本 —— 不可信输入
```

- 模型输出永远当作不可信输入；工具参数不能把任务从低档位提到更高档位，档位只在建任务时冻结。
- 工作区路径与命令 argv 由宿主重组，不把模型给的整串命令直接交给 shell。
- 外部副作用（GitHub 评论、PR、发外部消息）仍走 approval/effect ledger。
- shell、浏览器与桌面工具继承当前用户权限，Hearth 不宣称内核级隔离。

## 3. 威胁与缓解

| # | 威胁 | 缓解 | 验证 |
| --- | --- | --- | --- |
| T1 | 高权限任务误删主目录 | 新任务默认 `workspace`，只读 / 工作区档位由 `readRoots`、`writeRoots` 与动作策略共同收口；只有显式 `trusted` / `danger` 获得整盘能力。所有档位都硬拒绝 `.ssh`、`.gnupg`、`master.key`、`*.pem` 等密钥路径。原生 shell 仍受命令策略约束而非 OS 沙箱 | `permissions.test.ts`、`service.test.ts`、`app.test.ts` |
| T2 | 模型通过工具参数改写权限字段 | 权限在任务创建时由 `resolveTaskPermissions` 冻结；工具参数只能在冻结后的 `permissions` 内动作，不能提档 | `permissions.test.ts`、`executor-adapter.test.ts` |
| T3 | 命令写出任务工作区 | 文件工具按档位 roots 收口；cwd 默认在工作区内，但原生 shell 命令仍可能用绝对路径触达当前用户可访问的位置。需要恶意代码隔离时必须使用外部 VM/容器 | `shell-session.test.ts`、`permissions.test.ts` |
| T4 | 子进程读取宿主 API key 外传 | child env 白名单 + secret 正则过滤 + `HEARTH_*` 过滤；这是合作式过滤，不阻止显式读取文件 | `child-env` 相关单测 |
| T5 | 命令访问任意网络 | `danger` 档位 `networkMode=open`；`workspace` / `trusted` 档位按 allowlist 或 deny，由 shell 与 fetch 工具在调用前检查 | `permissions.test.ts` |
| T6 | 破坏性命令模式 | `command-policy.ts` 在 spawn 前拒绝已知破坏性模式；不是完整命令审计 | 命令策略单测 |
| T7 | 提权被静默执行、无法追责 | 已删除提权 API、任务安全视图与事件；不存在提权路径 | `app.test.ts` |
| T8 | 运行中改权限 | `task.permissions` 建任务即冻结，运行中没有提权 API；会话里切换档位只影响之后创建的任务 | `app.test.ts` |
| T9 | 后台动作未经用户确认 | 后台工具任务与外部副作用仍进入 `ApprovalManager`；前台工具提示已移除 | `approvals`、`background-tools.test.ts` |

## 4. 权限模型

1. 任务创建时 `resolveTaskPermissions` 把档位冻结进 `task.permissions`：`read-only` 只读、`workspace` 工作区读写、`trusted` / `danger` 整盘可写（网络分别 allowlist / open）。未指定档位时默认 `workspace`。
2. `approvalMode`（`necessary` / `workspace` / `full`）只决定动作策略要不要问，不改变文件或网络能力。`full` 不能把低权限档位提升为 `danger`。
3. 委派、Goal、调度和 onboarding 继承或计算任务档位，只能收窄而不能借 `fullAccess`、`approvalMode=full` 或 `networkMode=open` 提权。
4. 不存在运行中提权 API；切换档位只影响之后创建的任务，已冻结的任务不重新解析。
5. Codex 与 DeepSeek Harness 接收解析后的四档映射；Codex 联网还受任务网络模式控制，DeepSeek Harness 当前 SDK 没有独立网络开关。

## 5. 剩余风险与不承诺

- **没有通用内核级沙箱**：档位约束 Hearth 工具层，但不能约束主动绕过工具层的同用户进程。只应在愿意暴露给 Agent 的机器与仓库上运行。
- **策略是协作式的**：命令策略与动作策略只约束走 Hearth 工具层的调用，无法约束故意绕过工具层的进程。
- **共享工作区缓存**：workspace 内 `.hearth/cache` 可能被后续任务复用；任务间不是强 tenant 隔离。
- **审计是本地 append-only 文件/事件**：能防误操作与事后追责，不能防拥有宿主文件权限的攻击者篡改。
- **不覆盖供应链**：npm/pip 依赖、浏览器扩展与外部 MCP server 是否可信，不在本模型内。

## 6. 安全测试清单

- `packages/core/src/permissions.test.ts`：档位解析、roots 收口与审批模式派生。
- `apps/server/src/app.test.ts`：新建任务权限快照、旧字段兼容。
- `apps/server/src/background-tools.test.ts`：后台工具审批门。
- `apps/server/src/tools/shell` 相关测试：命令策略与 stdin/后台进程行为。

## 7. 事件响应

1. 立即取消任务；已完成的破坏用 checkpoint 或 git/worktree 恢复。
2. 检查任务事件与后台审批记录，确认是否有外部副作用被放开。
3. 若发生凭据泄露，轮换对应 key；Hearth 不保存子进程环境中的第三方 secret。
4. 非 git 目录不承诺完整回滚。

## 8. 插件边界（Host 代码与 Worker）

| 形态 | 信任假设 | 隔离 | 不得声称 |
|---|---|---|---|
| `declarative` | 只提交 JSON 数据；宿主解释 | 无代码执行 | 不能当作可执行贡献使用 |
| `worker` | 插件代码可在 Worker 内运行 | 独立 Node Worker、独立事件循环、崩溃只撤销该插件贡献 | **不是恶意代码沙箱**：Worker 与宿主同用户、同文件权限、同网络，代码仍可读写用户目录 |
| `host` | 宿主代码，安装即执行 | 无进程隔离；需要 `permissions.hostCode = true`、插件专用审批与组件解析器 | 不能绕过内核账本、审批、租约或密钥库 |

具体边界：

- Worker 插件通过消息 RPC 请求宿主能力；宿主按 manifest 的 `permissions`、run scope 与审批结果决定是否放行，而不是靠 Worker 自我约束。
- 安装 npm/Git/tarball 插件等于引入第三方代码；构建脚本必须显式批准，安装默认使用 `--ignore-scripts`。
- `host` 插件不能靠 manifest 声明进入进程：没有注册组件解析器时激活失败（`PLUGIN_COMPONENT_UNRESOLVED`）。
- 插件不能替换内核能力（事件账本、任务持久化、operation 账本、审批、租约、密钥）；这些能力只对插件可读可用。
- 需要抵御恶意插件时必须引入独立进程/OS 级隔离，并另立 ADR；当前模型只承诺故障隔离、权限审批与可回滚。
