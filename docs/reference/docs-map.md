---
title: 文档地图
description: Hearth OS 文档站的分类、推荐阅读顺序、维护规则与事实源。
---

# 文档地图

正式长文只保存在 `docs/`，站点直接从这里构建。文档使用中文标题，按用途分类，不按写作时间堆叠。

## 目录结构

| 目录 | 内容 | 入口 |
|---|---|---|
| `docs/getting-started/` | 产品定位、安装、启动、首次验证、日常使用 | [开始使用](/getting-started/) |
| `docs/architecture/product/` | 产品目标、边界、交互与取舍 | [产品设计](/architecture/product/) |
| `docs/architecture/system/` | 按源码整理的运行时实现 | [源码实现](/architecture/system/) |
| `docs/architecture/threat-model.md` | 资产、信任边界与攻击面 | [威胁模型](/architecture/threat-model) |
| `docs/guides/` | 演示与基准测试的完整流程 | [指南](/guides/) |
| `docs/development/` | 贡献、工程、发布、场景、包、插件开发与基准工具 | [开发](/development/) |
| `docs/operations/` | 可观测性、容量、GPU 调度与运行维护 | [运维](/operations/) |
| `docs/reference/` | 术语、FAQ、清单、常量、决策、接口、插件 API 与契约 | [参考](/reference/) |
| `docs/evidence/` | 能力矩阵与运行时技术报告 | [证据](/evidence/) |
| `docs/releases/` | 版本状态、发布说明与安装验收 | [发布](/releases/) |
| `docs/archive/` | ADR、旧验收、历史实验 | [归档](/archive/) |

## 推荐阅读顺序

1. 第一次使用：产品定位 → 安装 → 启动 → 首次运行验证。
2. 了解代码：架构总览 → 源码实现 → 与当前工作相关的模块。
3. 修改代码前：工程结构与技术栈 → 验证与门禁 → 白盒场景回归。
4. 判断能力边界：当前交付状态 → 能力矩阵 → 技术报告。
5. 需要复现实验：基准测试指南 → 基准工具与 Harbor → [hearth-eval 结果](https://hearthproject.github.io/hearth-eval/)。
6. 追溯历史决策：归档中的 ADR 与旧验收。

## 维护规则

1. 站点可见标题与正文使用中文；行业标准名、API、命令、字段名和外部产品名保留原文。
2. 一个稳定主题只保留一个当前文档。按日日志、一次性运行输出和临时报告不进 `docs/`。
3. 产品设计解释“为什么”，源码实现解释“现在怎么实现”，证据解释“已经做到什么程度”。
4. 移动或删除页面时，同步更新侧栏、正文链接、README 和脚本中的必需文件清单。
5. 不把计划、fixture、fake model、历史快照或 compatibility aggregate 写成官方全量成绩。
6. 提交前运行 `npm run docs:build`，确认没有死链、导航缺失或构建错误。
