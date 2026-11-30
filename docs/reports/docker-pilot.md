# Docker sandbox pilot

日期：2026-11-30（CST）
主机：Windows 11 / Docker Desktop 29.8.2（linux/amd64）
镜像：`node:22-bookworm-slim`
镜像 digest：`sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb`（经 `docker.m.daocloud.io/library/node:22-bookworm-slim` 拉取后本地重 tagged）

## 命令

```powershell
cd D:\App\hearth-os
docker pull docker.m.daocloud.io/library/node:22-bookworm-slim
docker tag docker.m.daocloud.io/library/node:22-bookworm-slim node:22-bookworm-slim
$env:HEARTH_TEST_DOCKER='1'
npx vitest run apps/server/src/sandbox/docker-integration.test.ts
```

## 结果

```
✓ DockerSandboxProvider real container > runs a command with a writable workspace and read-only rootfs  992ms
✓ DockerSandboxProvider real container > denies outbound network by default  1078ms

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

这个失败是真实容器验收的价值：合同测试不会发现宿主环境泄漏，只有 `docker run` 会。

## 未完成

- 本轮只验证 `DockerSandboxProvider` 契约；没有跑 Harbor 10 题 pilot（无模型 key）。
- 不能把这次 2/2 写成模型能力分数；它只证明沙箱边界可用。
