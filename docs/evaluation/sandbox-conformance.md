# Sandbox conformance（2026-11-29）

本记录只陈述实际跑过的测试；Linux 真实 Docker 路径本机未执行。

## 命令

```powershell
cd D:\App\hearth-os
npm run test:sandbox
npx vitest run apps/server/src/sandbox/conformance.test.ts apps/server/src/sandbox/docker-sandbox.test.ts
```

## 结果

| 套件 | 场景 | 结果 |
| --- | --- | --- |
| Windows AppContainer | 交互式 ConPTY、workspace-write 允许、read-only 拒绝、越界写拒绝、secret 过滤、默认断网、junction 越界、helper 关闭杀子进程等 13 项 | 通过（本机 Windows） |
| Docker 单元 | 默认 `--network none`、read-only rootfs、workspace 挂载、cap drop/no-new-privileges、越界 cwd、allowlist 无代理 fail-closed、代理放行、danger 显式策略 | 通过（fake docker runner） |
| Conformance | 8 个确定性场景 | 通过 |

## 未执行

- `HEARTH_TEST_DOCKER=1` 的真实容器用例：本机 Docker daemon 未运行（`docker version` 连接失败）。
- Linux 主机上的 AppArmor/seccomp 实际验证。

因此结论是：Windows 路径为真实实现并真实跑过；Linux Docker 为完整实现 + fake runner 单测，真实容器运行仍待 CI/有 Docker 的环境复验。代码在不支持平台会以 `SandboxUnavailableError` fail-closed，不会静默 full-access。
