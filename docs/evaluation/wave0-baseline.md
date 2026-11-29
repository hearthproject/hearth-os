# Wave 0 基线：2026-11-29

本记录只描述本地可复现事实，不含 benchmark 成绩。工作区中的 `.hearth-scratch/`、日志、截图等用户文件未纳入提交。

## 代码状态

| 项 | 值 |
|---|---|
| 分支 | `main` |
| 起点 commit | `45dff5ec` |
| Node | 22.23.2 |
| npm | 10.9.8 |

## 验证结果

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | 162 文件；1280 通过；15 跳过 |
| `npm run test:web` | 1 文件；1 通过（jsdom + Testing Library） |
| `npm run lint` | 0 error；95 warning（未使用变量/导入、useConst） |
| `npm run knip` | 0 error；已知依赖审计项 12 条（Wave 8 处理） |
| `npm run coverage` | Statements 65.17%；Branches 68.59%；Functions 77.06%；Lines 65.17% |
| `npm run docs:build` | 通过 |

覆盖率下限已写入 `vitest.config.ts`：statements 64 / branches 67 / functions 75 / lines 64。

## 新增工程能力

1. Biome lint + 变更文件 format 检查。
2. Knip dead-code 审计（当前只对 unresolved 失败，依赖项先警告）。
3. Vitest v8 coverage + 下限。
4. Web 组件测试 harness（`vitest.web.config.ts` + `test-setup.ts`）。
5. CI 增加 lint、knip、coverage、web test、coverage artifact。
6. 10 条 ADR + 运行时常量生成器（README 防漂移）。

## 已知风险（未在本 Wave 处理）

- 默认权限仍由服务层强制 full-access（Wave 1）。
- Linux 无沙箱 provider（Wave 1）。
- Eval 的 CODE case 自报 `testsPassed`（Wave 3）。
- benchmark_* 表未初始化、Harbor adapter 缺失（Wave 4）。
- 多 Agent 写合并、OTel、worker、配额、god file 拆分（Wave 5/6/8）。

## 复现

```powershell
cd D:\App\hearth-os
npm run lint
npm run knip
npm run typecheck
npm run coverage
npm run test:web
npm run docs:build
```
