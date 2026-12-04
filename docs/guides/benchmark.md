---
title: '基准测试运行指南'
---

# 基准测试运行指南

本仓库提供基准适配器和合成夹具，不附带可以直接引用的模型分数。夹具输出只用于验证执行链路，不能当作模型能力成绩。

## 1. 离线夹具门禁

```bash
npm run bench:fixture
```

预期：

- 3 个任务：`pass`、`fail`、`timeout`
- `fixturesMatched: 3`
- 报告来源为 `synthetic_fixture`
- 模型调用为 0，成本为 0 USD

## 2. 不调用模型的适配器冒烟

在产生真实模型费用前，先用 fake agent 验证统一结果契约：

```bash
npm run bench:build
npm run bench:harbor-test
npm run bench:swebench -- --dataset instances.jsonl --repo-dir <本地仓库> --out out/ --dry-run
```

`--dry-run` 只解析实例并打印验证命令，不克隆仓库、不应用补丁、不调用模型。Harbor 测试使用 Python 夹具输出合法的 `hearth-bench-agent-result/1`。

## 3. 真实基准前置条件

- Docker daemon 可访问，先用 `docker info` 检查。
- Harbor 与 Terminal-Bench 2.x 环境已准备。
- SWE-bench Verified 数据集与每个实例所需镜像已准备。
- 模型端点与 API Key 只通过环境变量提供，不写入仓库。

## 4. 逐级扩大运行范围

先跑一题，检查产物、补丁与验证结果，再跑 5 题，最后运行完整分组。不要从零直接启动 89 题 Terminal-Bench 或 500 题 SWE-bench。适配器损坏时也可能生成看似合理但没有意义的表格。

```bash
npm run bench:suite -- --suite tasks.jsonl --report report.json   --model <模型> --base-url <地址> --api-key "$HEARTH_MODEL_API_KEY"   --workers 2 --quota-minutes 180 --retries 1 --sandbox docker

npm run bench:report -- --input report.json --markdown report.md --csv report.csv
```

`--workers` 限制并发，`--quota-minutes` 在预算耗尽后停止调度新任务，`--resume` 跳过已有报告中已经通过的任务。每个任务保留 `patch.diff` 与产物。

## 5. 每次运行必须记录

- 执行框架提交、模型、上下文窗口、预算与并发数
- 数据集名称与版本
- pass@1、pass@k、Wilson 95% 区间与实际计分样本数
- 成本、p50/p95 延迟与失败分类
- 补丁和产物路径

缺少任一项时，运行状态应标为 `incomplete`，不能写成 `passed`。

## 6. 常见故障定位

| 现象 | 优先检查 |
| --- | --- |
| 所有任务超时 | 容器镜像与运行环境 |
| 补丁可应用但测试失败 | 验证命令与仓库快照 |
| 多次运行分数不同 | 并发、温度、预算与缓存上下文 |
| `docker: permission denied` | Docker daemon socket 与用户权限 |

## 7. 结论使用规则

基准表只能来自有记录的运行。合成夹具用于测试运行链路，永远不能证明模型能力。主仓库当前只保留执行器、证据与适配器，真实 case、评分和实验数据位于 [hearth-eval](https://github.com/hearthproject/hearth-eval)。
