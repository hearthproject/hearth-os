---
title: '文档地图'
description: 'Hearth 中文文档的分类、推荐阅读顺序、维护规则和事实源。'
outline: [2]
---

# 文档地图

<p class="lead">正式长文只保存在 <code>docs/</code>，站点直接从这里构建。文档全部使用中文标题，并按设计、架构、状态、评测、证据、报告、指南、运维和附录分类。</p>

## 目录结构

| 目录 | 内容 | 入口 |
| --- | --- | --- |
| `docs/全部文档.md` | 全站中文标题、分类与正文入口 | [全部文档目录](/全部文档) |
| `docs/design/` | 产品定位、任务链路、执行器、上下文、安全与桌面设计 | [总体设计](/design/) |
| `docs/architecture/` | 完全依据当前源码整理的 18 篇代码架构说明 | [代码架构](/architecture/) |
| `docs/delivery/` | 当前版本范围、交付状态和未完成边界 | [当前状态](/delivery/status) |
| `docs/evaluation/` | 正式评测结论、长跑验收与复现命令 | [评测与验证](/evaluation/) |
| `docs/evidence/` | 能力证据矩阵与完成审计 | [能力证据矩阵](/evidence/capability-matrix) |
| `docs/reports/` | 技术报告、持久执行、Cassette、Docker 与调度专题 | [技术报告](/reports/technical-report) |
| `docs/guides/` | 基准测试与八分钟离线演示的运行指南 | [基准测试说明](/guides/基准测试说明) |
| `docs/ops/` | 可观测性、Worker、配额、容量与 SLO | [运维与观测](/ops/observability) |
| `docs/security/` | 威胁模型与安全边界 | [威胁模型](/security/threat-model) |
| `docs/releases/` | 发布说明与安装包验收 | [0.9.0 发布说明](/releases/0.9.0) |
| `docs/brand/` | 品牌标志、配色与使用规范 | [品牌标志使用说明](/brand/) |
| `docs/project/` | 构建时从根目录和包级源文件生成的完整站内页面，不重复提交到仓库 | [仓库文档](/project/) |
| `docs/reference/` | 工程、风险、决策、术语、清单与维护资料 | [附录](/reference/) |
| `docs/adr/` | 已经确定并持续约束实现的架构决策 | [架构决策记录](/adr/) |

## 推荐阅读顺序

1. 想一次浏览全部页面时，先打开[全部文档目录](/全部文档)，也可以直接使用站点右上角的全文搜索。
2. 先读[总体设计](/design/)和[Hearth OS 项目说明](https://github.com/hearthproject/hearth-os#readme)，建立产品定位与任务链路。
3. 再读[当前交付状态](/delivery/status)和[能力证据矩阵](/evidence/capability-matrix)，区分已实现、已验证和明确留空。
4. 需要引用真实模型效果时，继续读[评测与验证](/evaluation/)和[可恢复 Agent 运行时技术报告](/reports/technical-report)。
5. 准备修改代码时，按模块阅读[代码架构](/architecture/)，并查看[工程实施](/reference/engineering)、[关键决策](/reference/decisions)和[架构决策记录](/adr/)。
6. 需要复现环境或演示时，使用[八分钟离线演示](/guides/八分钟离线演示)和[基准测试说明](/guides/基准测试说明)。

## 维护规则

1. 文档正文与标题使用中文。行业标准名称、API、命令、字段名和外部产品名保留原文。
2. 一个稳定主题只保留一个当前文档。按日日志、按 Wave 快照和一次性运行输出不再进入 `docs/`。
3. 测试输出、运行截图、临时报告和演示结果写入被 Git 忽略的本地目录，不提交为用户文档。
4. 设计文档解释“为什么”，源码架构解释“现在怎么实现”，交付状态与证据矩阵解释“已经做到什么程度”。
5. 删除或移动页面时，同步更新侧栏、正文链接、README 和脚本中的必需文件清单。
6. 提交前运行 `npm run docs:build`，确认没有死链、导航缺失或构建错误。
7. 不把计划、fixture、fake model、历史快照或 compatibility aggregate 写成官方全量成绩。
