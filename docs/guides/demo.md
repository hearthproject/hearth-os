---
title: '八分钟离线演示'
---

# 八分钟离线演示

更新：2026-12-02。目标：不调用真实模型，在一台干净机器上 8 分钟内证明五件事：

1. 真实 `SIGKILL` 后，账本留下未结算操作，恢复时不重复副作用；
2. 操作账本在 8 个不同故障注入边界不重复副作用，18 项长跑矩阵覆盖其中 6 个；
3. 18 项长跑/恢复矩阵通过；
4. Cassette 严格重放能拒绝指纹漂移；
5. 评测 catalog 71 题校验通过。

全程离线，不需要 API key。演示脚本：`npm run demo:8min`；最近一次输出写入本地忽略目录 `reports/demo/eight-minute-last-run.md`，不提交到文档树。

## 0. 准备（60 秒）

```bash
cd D:/App/hearth-os
npm ci
npm run build
```

预期：构建 exit 0。API/Web 可不启动；本演示只用 CLI 与测试。

## 1. 合成任务（90 秒）

```bash
npm run bench:fixture
```

预期：

- 三题 `pass / fail / timeout`；
- `bench/reports/terminal-mini.json` 落盘；
- 报告标 `synthetic_fixture`，不是模型跑分。

讲解点：fixture 只验证 harness 的完成/失败/超时分类，不证明模型能力。

## 2. 崩溃与恢复矩阵（150 秒）

```bash
npm run test:longrun
```

预期：`18 passed`。重点看三条：

- `survives 500 turns with bounded checkpoints`；
- `resumes twice from committed checkpoints without replaying tools`；
- `keeps a stalled child visible and resumes it from a persisted session`。

讲解点：这里的“kill”是确定性故障注入，不是真实 `kill -9`；它证明状态机，不证明真实内核时序。真实进程被杀见下一节。

## 3. 真实 kill -9（60 秒）

```bash
npm run demo:crash
```

预期：7 个 PASS，`signal=SIGKILL`，账本从 `dispatched` 变 `unknown`，同一 tool call 重跑执行 0 次，效果文件 sha256 不变。报告写入 `reports/demo/crash-recovery-last-run.md`。

讲解点：子进程真的在 T1 之后、T2 之前被杀；父进程重新打开 JSONL 账本，标 unknown，再由 runtime 的 replay guard 拒绝执行。这是内核级终止，不是 hook。

## 4. 账本与重放（120 秒）

```bash
npx vitest run packages/agent-runtime/src/operations/runtime-operations.test.ts packages/agent-runtime/src/harness/cassette.test.ts
```

预期：`23 passed`。

- 账本 11 条：prepare/dispatch/settle 前后、T2 失败、超时、外部写无回执 → `unknown`，拒绝自动重放。
- Cassette 12 条：record、strict replay、fingerprint mismatch、side-effect receipt。

讲解点：重复副作用为 0 是测试断言，不是口头承诺。

## 5. 评测 catalog（90 秒）

```bash
cd D:/App/hearth-eval
npx tsx packages/eval-cli/src/index.ts validate --repo . --json
```

预期：`ok: true`，`cases: 71`，10 个 family，`issues: []`。

讲解点：71 题里有 18 道长程题（11 道领域 + 7 道机制）。2026-12-02 的 120/120 正式消融矩阵保持冻结，2026-12-03 的独立实验补齐两条 600–900 秒轨迹和受控压缩收益测量。

## 6. Docker（可选，90 秒）

```bash
docker pull node:22-bookworm-slim
cd D:/App/hearth-os
$env:HEARTH_TEST_DOCKER='1'
npx vitest run apps/server/src/sandbox/docker-integration.test.ts
```

预期：`2 passed`。一条验证只读 rootfs + workspace 写入，一条验证默认断网。没有 Docker 就跳过，不影响前四步。

## 7. 收尾（30 秒）

```bash
cd D:/App/hearth-os && git status --short
cd D:/App/hearth-eval && git status --short
```

预期：演示产物只出现在被忽略的 `bench/reports/` 与 `reports/demo/` 下；如出现源码改动，应单独核对。

## 录屏分镜

| 时间 | 画面 | 讲解 |
| --- | --- | --- |
| 0:00 | 终端准备 | 这不是模型 demo，是运行时证据 demo |
| 0:30 | `bench:fixture` | 三种终态分类 |
| 2:00 | `test:longrun` | 18 项，500 轮、两次恢复 |
| 4:00 | `demo:crash` | 真 SIGKILL、unknown、0 重复副作用 |
| 5:00 | 账本测试 | 8 个故障注入边界、unknown 不重放 |
| 6:10 | cassette | 指纹漂移拒绝重放 |
| 7:00 | eval validate | 71 题、18 长程 |
| 7:30 | Docker（可选） | 2/2 真容器 |
| 8:00 | 收尾 | 未执行项如实留白 |

## 不要做的事

- 不要把 `bench:fixture` 的合成结果说成真实通过率。
- 不要在录屏里展示真实 API key。
- 不要用 `git add -A` 把 `.hearth/`、`bench/reports/` 或截图提交。
- 恢复演示不要选择有外部副作用的工具（发邮件、发消息）。
- 不要把 `test:longrun` 的确定性故障注入说成真实 `kill -9`。
