# 多 Agent 合并一致性证据

更新：2026-11-29。对象：Hearth OS `main` 与 Hearth Eval `main` 本地实现。

## 已验证

| 场景 | 命令/测试 | 结果 |
| --- | --- | --- |
| 两个写成员改不同文件 | `apps/server/src/merge/merge.test.ts` | 2 个分支顺序合并成功，最终树同时含 `a.txt` 与 `b.txt` |
| 两个写成员改同一文件 | 同上 | 第二个合并返回 `conflict`，`shared.txt` 被列出；目标 HEAD 仍是第一个合并提交，工作区干净 |
| 三个写成员并行（2 不同文件 + 1 同文件） | 同上 | `attempted=3, merged=2, conflicts=1, lostChanges=1`；冲突分支仍在，改动未丢失 |
| 验收失败 | 同上 | 返回 `acceptance_failed`，目标 HEAD 不变 |
| 成功合并回滚 | 同上 | `rollbackMerge` 回到合并前提交；HEAD 漂移时拒绝回滚 |
| 合并 API | `apps/server/src/observability-routes.test.ts` 不覆盖 merge | 尚未有 HTTP merge 测试；路由已接 `mergeWorktree` |
| Eval 三个 merge case | `apps/eval-server/src/merge-cases.test.ts` | MERGE01/02/03 编译通过，fixture model 输出通过 state graders |

## 未验证/限制

- 没有使用真实模型驱动三个 `implement` 成员；合并测试直接用 Git 分支模拟成员提交。
- `mergeWorktree` 的验收命令是宿主命令，不在 Docker 沙箱内；这是设计边界，不是 conformance 通过项。
- HTTP merge 路由未加自动化测试；错误通过 `409` 或回执状态返回。
- Eval 的 merge case 使用确定性 fixture model 生成 `result/tree.json`，不是真实 agent 轨迹；案例主要验证 final-tree state grader 与场景定义可用。

## 复现

```powershell
cd D:\App\hearth-os
npx vitest run apps/server/src/merge/merge.test.ts
cd D:\App\hearth-eval
npx vitest run apps/eval-server/src/merge-cases.test.ts
```
