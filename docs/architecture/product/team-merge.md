---
title: '团队合并契约'
---

# 团队合并契约

更新：2026-11-29。Team v2 仍由 Lead 负责最终验收与合并；成员只在隔离 Worktree 中工作，不能直接改目标分支。

## 1. 成员类型与权限

| 类型 | 隔离 | 权限 | 可委派 |
| --- | --- | --- | --- |
| `explore` / `plan` / `review` | 无 Worktree | 只读，工具白名单来自父任务 | 可再委派一层只读成员 |
| `implement` | 独立 Worktree | 读根与写根都限定在该 Worktree 和 `.hearth/subagent-out` | 不可委派 |

`implement` 的权限是父任务工具集的子集：去掉 `delegate_task`、`agent*` 与全部 `mcp__*`；如果父任务没有任何写入工具，启动直接失败。成员不能提升权限，也不能访问父任务 Worktree 之外的路径。

## 2. 合并流水线

`apps/server/src/merge/merge.ts` 实现以下顺序：

1. 校验目标仓库和成员 Worktree 都是 Git 根目录。
2. 检查成员工作树与目标工作区都必须干净；未提交改动直接拒绝。
3. 计算 `baseSha...HEAD` 的 diff stat 与文件列表；没有改动返回 `nothing_to_merge`。
4. 在成员 Worktree 中依次运行验收命令；任一失败返回 `acceptance_failed`，目标分支不动。
5. 目标必须处于指定分支；默认用 `git merge --no-ff --no-edit`，也支持 `cherry-pick`。
6. 冲突时读取未合并文件，执行 `merge --abort` / `cherry-pick --abort`，并断言目标 HEAD 等于合并前提交、工作区干净；返回 `conflict`。
7. 成功时记录合并提交，写 `MergeReceipt` 到 `WORKSPACE_DIR/merge-receipts/<id>.json`。
8. `rollbackMerge` 只在目标 HEAD 仍等于该合并提交时允许 `reset --hard`，避免误回滚后续提交。

回执字段包括：`branch`、`baseSha`、`worktreeHead`、`targetHeadBefore`、`status`、`strategy`、`diffStat`、`files`、`acceptance`、`conflictedFiles`、`mergeCommit`、`rolledBack`、`message`、`receiptPath`。

## 3. 预算感知委派

子任务预算由 `RunBudget` 收窄：`maxTurns`、`maxToolCalls`、`maxTokens`、`maxDurationMs`、`maxUsd` 都取父预算与成员上限的较小值。运行时超限返回 `budget_exceeded`，`finishPartialAgent` 不再抛错，而是：

- 报告 `status: blocked`，写入 `budget` 回执（维度、实际用量、上限、是否未定价）；
- 不提交写成员的部分修改，不进入合并；
- 父任务继续调度，不被单个成员拖死。

USD 上限只有在调用方提供 `costEstimator` 时才能执行；没有价格时回执标记 `unpriced: true`，不会假装通过。

## 4. 界面

`MergePanel` 在任务结束后显示：成员分支、diff stat、文件列表、验收命令输入、合并按钮、回执状态、验收结果、冲突文件与回退说明。空 Worktree、404、409 时面板不显示；合并结果以 200 回执返回，冲突不是 HTTP 错误。

## 5. 已知限制

- 合并只支持单目标分支；没有跨仓库 cherry-pick 队列。
- 验收命令在成员 Worktree 中运行，使用宿主环境，不额外套沙箱；高信任命令应由调用方限制。
- 冲突不会自动解决，只保证回退干净；需要 Lead 或人工修改后重新合并。
- `maxUsd` 依赖外部价格函数，默认未接价格表。
- Team v2 最多 4 个成员并发，写成员不能再委派。


