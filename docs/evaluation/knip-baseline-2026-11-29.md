# Knip 基线（hearth-os，2026-11-29）

`knip.json` 不再关闭 `files/exports/types/duplicates/enumMembers`，而是把它们设为 `warn`，让 CI 保持绿色同时真实暴露死代码基线。Wave 8 才要求清零。

## 基线数量

| 类别 | 数量 |
| --- | ---: |
| Unused files | 22 |
| Unused dependencies | 5 |
| Unused devDependencies | 3 |
| Unused exports | 103 |
| Unused exported types | 218 |
| Duplicate exports | 1 |
| Unlisted dependencies | 2 |
| Unlisted binaries | 2 |

完整输出可由 `npm run knip` 复现。当前门禁只要求该命令退出码为 0，且基线数量不再增加；新增死代码需要在同一 commit 内处理或在 `knip.json` 中写明理由。
