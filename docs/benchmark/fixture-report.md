# Terminal-mini fixture 报告（2026-11-29）

## 运行

```powershell
cd D:\App\hearth-os
npm run bench:fixture
```

## 结果

- `scored`: 3（pass / fail / timeout）
- `passed`: 1（只有 pass fixture 满足测试）
- `fixturesMatched`: 3（三种行为都符合预期）
- 报告：`bench/reports/terminal-mini.json`
- `provenance`: `synthetic_fixture`，不是模型分数

三条 fixture 分别验证：

| fixture | 预期 | 实际 | 证明 |
| --- | --- | --- | --- |
| pass | 测试通过 | completed + exit 0 | 正常工具/测试/报告链路 |
| fail | 测试失败 | test_failure | verifier 能识别失败，不被 agent 总结骗过 |
| timeout | 命令超时 | test_timeout | 工具/测试超时被记录为失败类别 |

## Eval 消费

`hearth-eval` 的 Benchmark 页面新增 **Fixture dry-run** 面板：

1. 设置 `HEARTH_OS_ROOT=D:\App\hearth-os` 启动 eval server；
2. 点击“运行 fixture”，服务端执行 `tsx scripts/bench/fixture.ts --report <artifact>/terminal-mini.json --keep true`；
3. 面板轮询状态并显示 stderr 日志；完成后可一键“导入该 fixture 报告”。

报告导入后 provenance 保留为 `synthetic_fixture`，不能与 Harbor 真实 job 或模型分数混用。
