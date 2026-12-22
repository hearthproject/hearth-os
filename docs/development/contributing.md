---
title: '参与贡献'
description: 'Hearth 的仓库结构、本地运行、中文写作约定、提交检查与文档事实源。'
outline: [2]
---

# 参与贡献

<p class="lead">Hearth 当前源码版本是 0.9.1，尚未发布；GitHub 最新 Release 仍是 v0.9.0。最有价值的贡献是修正事实、补充可复现证据、改进可靠性边界，以及让实现者更容易理解当前代码。</p>

## 文档结构

正式文档只放在 `docs/`，站点直接从这里构建。仓库根目录的 `README.md`、`CONTRIBUTING.md`、`SECURITY.md` 和 `CHANGELOG.md` 承担 GitHub 入口、协作、安全与版本记录职责，正文内容仍以 `docs/` 为主唯一事实源。

| 目录 | 内容 |
|---|---|
| `docs/getting-started/` | 产品定位、安装与首次运行 |
| `docs/architecture/product/` | 产品设计与任务链路 |
| `docs/architecture/system/` | 依据源码整理的运行时实现 |
| `docs/guides/` | 使用、演示与集成指南 |
| `docs/development/` | 工程结构、测试、场景与发布流程 |
| `docs/operations/` | 可观测性、容量、备份与运行维护 |
| `docs/reference/` | API、契约、品牌、安全与术语 |
| `docs/evidence/` | 能力矩阵、技术报告与真实运行证据 |
| `docs/releases/` | 版本范围、安装验收与当前状态 |
| `docs/archive/` | 历史 ADR、旧证据与已退役页面 |
| `docs/.vitepress/` | 只读站点配置与自动侧栏 |

评测题库、评分器、实验编排与人工复核属于 `hearth-eval`，不写进本仓当前状态页，也不把评测结果复制到 OS 证据页。

## 本地运行

需要 Node.js 22.13 或更新版本以及 npm。

```bash
npm ci
npm run docs:dev
npm run docs:build
npm run docs:preview
```

构建产物写入 `docs/.vitepress/dist`，不要提交。

## 写作约定

- 每个 Markdown 文件的 H1 必须是清晰、具体的中文标题。
- 行业标准名称、代码标识符、API、命令和外部产品名可以保留英文。不要为已有中文概念另造英文对照标题。
- 先讲当前结论，再讲原因、证据和边界。计划、历史背景与临时过程不单独形成长期文档。
- 比较信息优先用表格，操作步骤用短列表，同一页避免重复解释相邻页面的设计。
- 区分事实、判断和待验证假设。未执行、待复核和失败必须如实写出，不能用 0 或“已完成”替代。
- 生成日志、截图、基准输出和一次性演示结果写入本地忽略目录，不放进 `docs/`。
- 移动、删除或重命名文档时，同时更新侧栏、正文链接和脚本中的必需文件清单。

## 提交检查

提交前至少运行：

```bash
npm run docs:build
```

涉及运行时、协议或用户可见行为时，还应按改动范围运行对应的测试、类型检查和构建命令。提交说明应写清楚事实变化、证据来源和仍未覆盖的边界。

项目使用 Apache-2.0 许可证。提交贡献即表示同意按该许可证发布内容。
