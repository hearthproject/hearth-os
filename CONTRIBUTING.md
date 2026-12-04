# 参与 Hearth OS 开发

更新：2026-12-04。文档站：<https://hearthproject.github.io/hearth-os/>。这个仓库的默认分支是 `main`；本仓库的维护流程允许直接在 `main` 上小步提交，不要求 feature branch，但每个提交必须能独立回滚。

## 开始之前

```bash
npm ci
npm run typecheck
npm test
```

要求 Node 22.13+。Windows 额外需要 Rust toolchain 才能构建 Tauri 桌面端；没有 Docker 时沙箱集成测试会自动跳过，不要把它当成通过。

## 提交规则

- 一个提交只做一件事；强耦合的跨包改动可以合并，但要在提交正文说明原因。
- 提交信息用英文，格式 `type(scope): summary`，例如 `fix(scheduler): keep lease on recoverable runs`。
- 不提交 `.hearth/`、`.hearth-scratch/`、截图、日志、真实 API key。
- 改动行为必须带测试；只改文档可以只跑 `npm run docs:build`。
- 不留 `// TODO` 式半成品；做不完的能力在能力矩阵标 `real_run_pending` 或 `not_implemented`。

## 证据要求

每个用户可见能力至少要有：

1. 代码位置；
2. 一个能复现的测试/脚本；
3. `docs/evidence/capability-matrix.md` 中的一行，含证据等级与已知限制。

证据等级只能是：

- `implemented`：有实现 + 单测/集成测试；
- `fixture_verified`：fake model / 合成数据端到端跑过；
- `real_run_pending`：代码在，但本次没有真实数据；
- `not_implemented`：不支持。

禁止把 fixture 结果写成通过率，禁止把历史跑分当成当前能力。

## 真实 benchmark

默认不跑真实模型/真实数据集。需要时显式设置：

```bash
HEARTH_ALLOW_REAL_BENCH=1 npm run bench:suite
```

没有该变量时，benchmark 脚本应拒绝启动或只跑 fixture。真实跑分报告必须带 `provenance: real` 与原始报告路径。

## 目录与边界

- `apps/server` 只做 HTTP/调度/存储编排，不把模型协议塞进路由；
- `packages/agent-runtime` 不依赖 server，工具与模型通过接口注入；
- `packages/eventlog` 不依赖 web；
- 新文件尽量 < 800 行；超过 1500 行的文件必须拆，或在 PR 里说明为什么暂时不拆。

## 安全

- 外部副作用（发消息、写第三方）必须走审批，不允许新增“默认放行”路径；
- 工具必须登记 `effect/idempotency/resources/approval/audited`，未知工具按 `unknown` 处理；
- 发现漏洞按 `SECURITY.md` 私下报告，不要开公开 issue。

## 文档

- 用户可见行为变化：更新 `docs/getting-started/`、`docs/guides/` 或 `docs/architecture/product/`；
- 运行时实现变化：更新 `docs/architecture/system/`；证据变化更新 `docs/evidence/`；评测题库与实验属于 `hearth-eval`；
- 新 ADR 放 `docs/archive/adr/`，编号递增，写清取舍与被否方案。


