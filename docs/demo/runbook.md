# Five-minute demo: crash, recover, replay, eval

更新：2026-11-30。目标：在一台干净机器上用 5 分钟证明四件事，不调用真实模型。

## 0. 准备（60 秒）

```bash
cd D:/App/hearth-os
npm ci
npm run build
npm run dev
```

预期：API 在 `127.0.0.1:8787`，Web 打开后能看到聊天页。首次启动会建 `.hearth/hearth.db`。

## 1. 跑一个合成任务（60 秒）

```bash
npm run bench:fixture
```

预期：

- `bench/fixtures/terminal-mini` 三题完成；
- 输出 `bench/reports/terminal-mini.json`；
- 报告标 `synthetic_fixture`，不是模型跑分。

## 2. 崩溃与恢复（90 秒）

1. 启动一个长任务（聊天里发一个需要多步工具的目标）；
2. 在工具执行中 `Ctrl+C` 杀掉 server；
3. 重启 `npm run dev`；
4. 打开任务页，预期状态为 `recoverable` 或继续执行，而不是从零重复。

看三处证据：

- 事件账本：`sqlite3 .hearth/hearth.db "select type, task_id, seq from events order by seq desc limit 10;"`；
- run journal：`.hearth/runs/<runId>/journal.jsonl`（有 intent/result/checkpoint）；
- 任务页恢复提示：未知副作用显示为 `orphaned`，要求确认。

## 3. 重放一次轨迹（60 秒）

```bash
npx vitest run packages/agent-runtime/src/harness/cassette.test.ts
```

预期四类断言通过：record、strict replay、fingerprint mismatch、side-effect receipt。若手工跑：

- 用 `strict_replay` 指向已录 cassette；
- 改一个 prompt 字符，预期 `CASSETTE_MISS`，并给出差异字段。

## 4. 评测与报告（60 秒）

```bash
cd D:/App/hearth-eval
npm ci
npx tsx packages/eval-cli/src/index.ts validate --repo . --json
```

预期：`ok: true`，53 个 case，10 个 family，`memory: 5`。

```bash
npx vitest run packages/eval-core/src/memory-tool-ab.test.ts
```

预期：MEM/TOOL 各 10 对合成 fixture，`direction: better`，seed 可复算。页面 `/leaderboard` 显示 `synthetic` 标签，真实筛选为空。

## 5. 收尾检查（30 秒）

```bash
cd D:/App/hearth-os && npm run typecheck && git status --short
cd D:/App/hearth-eval && npm run typecheck && git status --short
```

预期：typecheck 0；`git status` 只显示你刚产生的临时文件，不显示未提交的源码。

## 录屏截图位

| 时间 | 画面 | 说明 |
| --- | --- | --- |
| 0:00 | 终端 `npm run dev` | 服务启动 |
| 0:30 | 聊天页长任务 | 工具调用进行中 |
| 1:30 | 杀掉进程 | 终端 `^C` |
| 1:45 | 重启后任务页 | `recoverable` / 继续 |
| 2:30 | journal 文件 | intent/result/checkpoint |
| 3:30 | cassette 测试 | 4 类通过 |
| 4:30 | eval CLI validate | `ok: true` |
| 5:00 | leaderboard | synthetic 标签，真实为空 |

## 不要做的事

- 不要把 `bench:fixture` 的合成结果说成真实通过率；
- 不要在录屏里展示真实 API key；
- 不要用 `git add -A` 把 `.hearth/`、`.hearth-scratch/` 或截图提交；
- 恢复演示不要选择有外部副作用的工具（发邮件、发消息）。
