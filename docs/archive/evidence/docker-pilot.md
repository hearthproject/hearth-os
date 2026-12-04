---
title: 'Docker 沙箱试运行'
status: archived
---

# Docker 沙箱试运行

> 归档文档：以下内容只用于追溯历史设计与旧证据，不代表当前实现。

日期：2026-11-30（CST）
主机：Windows 11 / Docker Desktop 29.8.2（linux/amd64）；另在 GitHub Actions `ubuntu-latest` 原生 Docker 复验
镜像：`node:22-bookworm-slim`
镜像 digest：`sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb`（Windows 经 `docker.m.daocloud.io/library/node:22-bookworm-slim` 拉取后本地重 tagged；Linux CI 直接拉取官方镜像）

## 命令

```powershell
cd D:\App\hearth-os
docker pull docker.m.daocloud.io/library/node:22-bookworm-slim
docker tag docker.m.daocloud.io/library/node:22-bookworm-slim node:22-bookworm-slim
$env:HEARTH_TEST_DOCKER='1'
npx vitest run apps/server/src/sandbox/docker-integration.test.ts
```

```yaml
# .github/workflows/ci.yml（verify job）
- run: docker pull node:22-bookworm-slim
- run: HEARTH_TEST_DOCKER=1 npx vitest run apps/server/src/sandbox/docker-integration.test.ts
```

## 结果

Windows Docker Desktop（2026-11-30）：

```
✓ DockerSandboxProvider real container > runs a command with a writable workspace and read-only rootfs  992ms
✓ DockerSandboxProvider real container > denies outbound network by default  1078ms

Test Files  1 passed (1)
Tests       2 passed (2)
```

Linux CI（GitHub Actions run [46416106003](https://github.com/hearthproject/hearth-os/actions/runs/46416106003)，head `6c257281`）：

```
✓ DockerSandboxProvider real container > runs a command with a writable workspace and read-only rootfs
✓ DockerSandboxProvider real container > denies outbound network by default

Test Files  1 passed (1)
Tests       2 passed (2)
```

两条断言都真实执行了容器，而不是 mock runner：

1. 容器内 `/workspace/probe.txt` 可写，`/etc/hearth-probe` 因只读 rootfs 写入失败并输出 `read-only`。
2. `network=deny` 下容器内 `fetch('https://example.com')` 输出 `DENIED`。

## 首次失败与修复

第一次运行两条都失败：

```
[FATAL tini (7)] exec docker-entrypoint.sh failed: No such file or directory
expected 127 to be +0
```

根因不是 Docker 或镜像，而是 `DockerSandboxProvider` 把宿主 `policy.env` 原样用 `-e` 注入容器。Windows 的 `PATH=C:\...` 覆盖了镜像的 Linux `PATH`，`tini` 找不到 `docker-entrypoint.sh`，退出 127。

修复：

- 容器环境不再透传宿主路径类变量（`PATH`、`SystemRoot`、`WINDIR`、`USERPROFILE`、`APPDATA` 等），固定容器 `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`。
- 保留 `LANG`、`LC_*`、`TERM`、`SHELL` 与显式代理变量（allowlist 需要），其余宿主变量不进入容器。
- 新增单测：`does not leak host paths into the container environment`，断言 argv 里没有 `C:\Windows`，且 `PATH` 是容器值。

Linux CI 又暴露第二个真实问题：容器默认以镜像的 `node` 用户（uid 1000）运行，而 GitHub runner 的临时工作区是 `runner` 用户（uid 1001）的 0700 目录，容器内写 `/workspace/probe.txt` 报 `Permission denied`，退出码仍为 0，宿主看不到产物。Windows Docker Desktop 的文件共享不暴露这个 uid 差异，所以本机是绿的。

修复：

- POSIX 宿主上，`DockerSandboxProvider` 增加 `--user <uid>:<gid>`，让容器进程以宿主用户身份写 bind mount；Windows 不传该参数。
- 新增单测：`runs as the host user on POSIX so the bind-mounted workspace stays writable`。
- 集成测试在宿主侧断言 `probe.txt` 真实存在且内容为 `workspace`，不再只看容器退出码。

这个失败再次说明真实容器验收的价值：合同测试不会发现宿主环境泄漏或 uid 错配，只有 `docker run` 会。

## 未完成

- 本报告只讨论 `DockerSandboxProvider` 的容器边界。Terminal-Bench 试跑结果与限制单独记录在[当前交付状态](/releases/status)和[可恢复 Agent 运行时技术报告](../../evidence/technical-report.md)。
- 不能把这次 2/2 写成模型能力分数；它只证明沙箱边界可用。

