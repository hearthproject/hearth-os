# Store 边界与迁移

`packages/eventlog` 正在从单一 `HearthStore` 类向 repository + migration 结构收敛。

## 已完成

- `schema.ts`：唯一基础 DDL 与 `CURRENT_SCHEMA_VERSION`。
- `migrations/runtime.ts`：运行期增量迁移（列补齐、索引）。
- `migrations/runner.ts`：按 id 记录已应用迁移，支持 `up`/`down` 与回滚；检测 `PRAGMA user_version` 落后时重跑兼容迁移。
- `store/meta-repository.ts`：`app_meta` 读写独立为窄 repository，`HearthStore` 只做委托。
- `store/repositories.ts`：Task/Run repository 的目标接口，后续实现按接口迁移。

## 未完成

- `database.ts` 仍有 task/run/evidence/memory 等领域方法，尚未物理拆成多个 repository 文件。
- `database.ts` 行数仍高于 1500，列入 `scripts/check-file-size.mjs` 债务基线。

## 约束

1. 兼容 facade：`HearthStore` 公共 API 不变，调用方无需改 import。
2. 迁移必须可重入：同一迁移在 schema 版本落后时重跑，不依赖一次性 marker。
3. 迁移失败必须回滚事务，不允许半升级状态。
