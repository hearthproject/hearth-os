---
title: '附录'
description: 'Hearth 的工程实施、风险、决策、自研边界、术语、日常使用和文档维护参考。'
outline: false
---

# 附录

<p class="lead">设计说明解释产品为什么这样设计，交付路线解释先做什么。附录保存实现、维护和评审时需要反复查阅的事实、边界与清单。</p>

<DocCardGrid :columns="2" :items="[
  { no: '01', title: '工程实施', text: '技术栈、运行形态、仓库组织、测试和发布约束。', link: '/reference/engineering' },
  { no: '02', title: '评测 Agent（独立）', text: '评测代码、场景、case、控制台与 native 30 题结果位于 hearth-eval。', link: 'https://hearthproject.github.io/hearth-eval/' },
  { no: '03', title: '风险与停止条件', text: '哪些信号说明应该暂停、回退或缩小产品。', link: '/reference/risks' },
  { no: '04', title: '关键决策', text: '已经确定、不能随手反转的产品与工程判断。', link: '/reference/decisions' },
  { no: '05', title: '自研与集成', text: 'Hearth 自己做哪一层，哪些成熟能力直接使用。', link: '/reference/build-vs-integrate' },
  { no: '06', title: '术语表', text: '统一任务、授权、执行、回执、记忆和评估等概念。', link: '/reference/glossary' },
  { no: '07', title: '默认清单', text: '审批前和标记完成前必须检查的事项。', link: '/reference/checklists' },
  { no: '08', title: '日常使用', text: '聊天、资料库、交接、定时任务与自用报告。', link: '/reference/daily-use' },
  { no: '09', title: '首次运行验证', text: '用自己的模型跑一次真实的读文件、写答案、跑测试最小任务。', link: '/reference/first-run' },
  { no: '10', title: '常见问题', text: '与 Coding Agent、Codex、联网、沙箱、多用户和手机端的关系。', link: '/reference/faq' },
  { no: '11', title: '参与贡献', text: '本地运行、写作约定、提交检查和文档事实源。', link: '/reference/contributing' },
  { no: '12', title: '构建、签名与发版', text: 'Tauri 构建、原生 helper、更新签名和发布产物。', link: '/reference/releasing' },
  { no: '13', title: '混合模式与执行器矩阵', text: '单 Agent、团队与三种执行器的能力矩阵和降级规则。', link: '/reference/mixed-modes' },
  { no: '14', title: '运行时常量', text: '由源码生成的子代理、todo、产物与文件上限。', link: '/reference/runtime-constants' },
  { no: '15', title: '架构决策记录 (ADR)', text: 'SQLite、操作账本、重放、权限、沙箱与重构顺序的决策。', link: '/adr/' },
  { no: '16', title: '文档地图', text: '整站结构、推荐阅读顺序和维护规则。', link: '/reference/source-map' }
]" />

第一次阅读时，建议先看[产品设计](/design/)和[交付路线](/delivery/)；遇到实现、评审或维护问题，再回到这里查对应条目。附录记录当前已经实现的工程事实、已知风险和仍需复核的清单，它不替代交付路线中的验收证据。
