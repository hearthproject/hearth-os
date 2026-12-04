---
title: '基准工具与 Harbor'
description: 离线夹具、Harbor installed-agent 适配、SWE-bench dry-run 与真实跑分前置条件。
---

# 基准工具与 Harbor

Hearth OS 提供基准适配器、合成夹具和 Harbor installed-agent 适配，不附带可以直接引用的模型分数。夹具只验证执行链路，不能当作能力成绩。

## 离线夹具

```bash
npm run bench:fixture
```

预期 3 个任务（pass、fail、timeout）、`fixturesMatched: 3`、来源 `synthetic_fixture`、0 次模型调用、0 美元成本。

## 适配器冒烟

```bash
npm run bench:build
npm run bench:harbor-test
npm run bench:swebench -- --dataset instances.jsonl --repo-dir <本地仓库> --out out/ --dry-run
```

`--dry-run` 只解析实例并打印验证命令，不克隆仓库、不应用补丁、不调用模型。

Harbor 测试只认 `HARBOR_PYTHON` 或本仓 `.hearth/harbor-venv`，不会自动探测 `hearth-eval` 的同级目录。

## 真实跑分前置条件

- Docker daemon 可访问，先用 `docker info` 检查。
- Harbor 与 Terminal-Bench 2.x 环境已准备。
- SWE-bench Verified 数据集与每个实例所需镜像已准备。
- 模型端点与 API Key 只通过环境变量提供，不写入仓库。

先跑一题，检查产物、补丁与验证结果，再跑 5 题，最后运行完整分组。不要从零直接启动 89 题 Terminal-Bench 或 500 题 SWE-bench。

```bash
npm run bench:suite -- --suite tasks.jsonl --report report.json \
  --model <模型> --base-url <地址> --api-key "$HEARTH_MODEL_API_KEY" \
  --workers 2 --quota-minutes 180 --retries 1 --sandbox docker

npm run bench:report -- --input report.json --markdown report.md --csv report.csv
```

`--workers` 限制并发，`--quota-minutes` 在预算耗尽后停止调度，`--resume` 跳过已通过任务。每个任务保留 `patch.diff` 与产物。

## 每次运行必须记录

- 执行框架提交、模型、上下文窗口、预算与并发数；
- 数据集名称与版本；
- pass@1、pass@k、Wilson 95% 区间与实际计分样本数；
- 成本、p50/p95 延迟与失败分类；
- 补丁和产物路径。

缺少任一项时标为 `incomplete`，不能写成 `passed`。

## 完整流程

按步骤执行的指南见[基准测试与 Harbor](../guides/benchmark.md)。正式题库、评分器、实验编排与结果在 [hearth-eval](https://hearthproject.github.io/hearth-eval/)。
