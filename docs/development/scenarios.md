---
title: '白盒场景回归'
description: 24 个白盒场景（P0 14、P1 10，默认 72 次运行）、报告格式、筛选运行与契约校验。
---

# 白盒场景回归

Hearth OS 在 `scenarios/` 维护 24 个白盒场景（P0 14、P1 10，默认 72 次运行）。它们直接实例化 `apps/server/src` 的审批、委派、上下文、记忆、调度、本体和任务图服务，验证运行时内部不变量，不依赖模型或外部评测控制面。

这些场景属于运行时仓库：场景定义与 OS 的类、服务、数据库结构一起演进。`hearth-eval` 只导入运行报告，不 import OS 源码。

## 运行

```bash
npm run typecheck:scenarios
npm run scenario:report
npm run scenario:report -- --only approval-rejected-stops,unknown-effect-reconcile
```

- `npm run typecheck:scenarios`：对场景与 runner 做 TypeScript 类型检查。
- `npm run scenario:report`：运行清单中的全部场景，默认每个场景重复 3 次。
- `--only`：按场景 id 逗号分隔，只跑指定场景。

运行使用内存或临时 SQLite、假用户、假偏好、假秘密和可控时钟，不读取真实账户或真实 `.hearth` 数据。

## 清单与报告

- 清单：`scenarios/manifest.json`，是场景定义的唯一真源。每项包含 `id`、`title`、`mechanism`、`priority`、`fault`、`expectedInvariant`、`repeat`、`tags`。
- 报告：默认写入 `.hearth/scenario-runs/<timestamp>/report.json`，schema 为 `scenario-report/1`。
- 终端摘要：运行结束打印一行 `HEARTH_SCENARIO_RESULT <json>`。
- 逐次证据：`<scenario>/run-N/evidence.json`，记录断言、观察值与失败原因。
- 人读摘要：同目录 `summary.md`。

报告 schema 在 `scenarios/schema/scenario-report.v1.json`，与 `hearth-eval` 的 `packages/eval-contract/schema/scenario-report.v1.json` 保持一致。

## 契约校验

```bash
npm run contract:check
```

该命令解析本地 schema，并在设置 `HEARTH_EVAL_REPO` 时与 eval 仓库中的同名文件比较哈希。未设置环境变量时只校验本地副本，不会自动探测同级目录。

## 与评测仓库的分工

| 事项 | hearth-os | hearth-eval |
|---|---|---|
| 场景定义与执行 | 拥有 | 不保留 |
| 场景报告生成 | `npm run scenario:report` | 只导入 |
| 报告历史与展示 | 不保留 | 导入、存档、展示 |
| 契约 schema 版本 | 消费 | 拥有 `packages/eval-contract` |

评测侧导入流程见 [hearth-eval：导入场景报告](https://hearthproject.github.io/hearth-eval/guides/scenario-import.html)。
