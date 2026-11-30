import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'
import { enDeliveryStages, zhDeliveryStages } from './delivery-sidebar.mjs'

const zhNav = [
  { text: '设计说明', link: '/design/', activeMatch: '^/design/' },
  { text: '代码架构', link: '/architecture/', activeMatch: '^/architecture/' },
  { text: '交付路线', link: '/delivery/', activeMatch: '^/delivery/' },
  { text: '调研', link: '/research/执行器工具与提示词边界调研', activeMatch: '^/research/' },
  { text: '评测', link: '/evaluation/', activeMatch: '^/evaluation/' },
  { text: '证据', link: '/evidence/capability-matrix', activeMatch: '^/evidence/' },
  { text: '开发日志', link: '/log/day-08', activeMatch: '^/log/' },
  { text: '附录', link: '/reference/', activeMatch: '^/reference/' }
]

const enNav = [
  { text: 'Design', link: '/en/design/', activeMatch: '^/en/design/' },
  { text: 'Code Architecture (ZH)', link: '/architecture/', activeMatch: '^/architecture/' },
  { text: 'Delivery', link: '/en/delivery/', activeMatch: '^/en/delivery/' },
  { text: 'Evaluation', link: '/en/evaluation/', activeMatch: '^/en/evaluation/' },
  { text: 'Dev Log', link: '/en/log/day-08', activeMatch: '^/en/log/' },
  { text: 'Appendix', link: '/en/reference/', activeMatch: '^/en/reference/' }
]

const zhDesignSidebar = [
  {
    text: '定位与任务',
    items: [
      { text: '总体设计', link: '/design/' },
      { text: '入口与交互', link: '/design/experience' },
      { text: '任务与持久执行', link: '/design/tasks' },
      { text: '计划模式', link: '/design/plans' },
      { text: '计划与任务清单', link: '/design/plan-tracking' },
      { text: '目标模式', link: '/design/goals' }
    ]
  },
  {
    text: '执行与控制',
    items: [
      { text: '控制面与授权', link: '/design/control' },
      { text: '执行器与路由', link: '/design/executors' },
      { text: '原生 Agent Runtime', link: '/design/native-agent-runtime' },
      { text: '单 Agent 与团队模式', link: '/design/agent-modes' },
      { text: '执行器原生团队模式', link: '/design/executor-team-modes' },
      { text: 'Team v2 合并契约', link: '/design/team-merge' },
      { text: 'Windows 原生沙箱', link: '/design/sandbox' },
      { text: '编码 Harness', link: '/design/coding-harness' },
      { text: '项目与工作区', link: '/design/projects' },
      { text: '委派、交接与沙箱', link: '/design/delegation-and-sandbox' },
      { text: '审批、接管与外部副作用', link: '/design/effects' },
      { text: '运行环境与安全', link: '/design/safety' },
      { text: '威胁模型', link: '/security/threat-model' }
    ]
  },
  {
    text: '上下文与长期运行',
    items: [
      { text: '存储与上下文架构', link: '/design/storage' },
      { text: 'Store 边界与迁移', link: '/design/store-boundaries' },
      { text: '个人上下文', link: '/design/personal-context' },
      { text: '记忆', link: '/design/memory' },
      { text: '工具与记忆运行时', link: '/design/tool-memory-runtime' },
      { text: '资料库与检索', link: '/design/knowledge' },
      { text: '上下文压缩', link: '/design/context-compaction' },
      { text: '对话上下文压缩', link: '/design/conversation-context' },
      { text: '多模态内容', link: '/design/multimodal' },
      { text: '浏览器自动化', link: '/design/browser' },
      { text: '评估与成本', link: '/design/evaluation' },
      { text: '可观测性', link: '/design/observability' },
      { text: '数据、备份与运维', link: '/design/operations' },
      { text: 'Windows 桌面版', link: '/design/desktop' },
      { text: '桌面版压缩实录', link: '/design/desktop-compression' },
      { text: 'Agent 参考模式', link: '/design/agent-reference-patterns' }
    ]
  }
]

const enDesignSidebar = [
  {
    text: 'Positioning and Tasks',
    items: [
      { text: 'Overall Design', link: '/en/design/' },
      { text: 'Entrances and Experience', link: '/en/design/experience' },
      { text: 'Tasks and Durable Execution', link: '/en/design/tasks' },
      { text: 'Plan Mode', link: '/en/design/plans' },
      { text: 'Goal Mode', link: '/en/design/goals' }
    ]
  },
  {
    text: 'Execution and Control',
    items: [
      { text: 'Control and Authority', link: '/en/design/control' },
      { text: 'Executors and Routing', link: '/en/design/executors' },
      { text: 'Native Agent Runtime', link: '/en/design/native-agent-runtime' },
      { text: 'Delegation, Handoff, and Sandboxing', link: '/en/design/delegation-and-sandbox' },
      { text: 'Approvals, Takeover, and External Effects', link: '/en/design/effects' },
      { text: 'Runtime and Safety', link: '/en/design/safety' }
    ]
  },
  {
    text: 'Context and Long-running Operation',
    items: [
      { text: 'Storage and Context Architecture', link: '/en/design/storage' },
      { text: 'Personal Context', link: '/en/design/personal-context' },
      { text: 'Memory', link: '/en/design/memory' },
      { text: 'Evaluation and Cost', link: '/en/design/evaluation' },
      { text: 'Data, Backup, and Operations', link: '/en/design/operations' },
      { text: 'Agent Reference Patterns', link: '/en/design/agent-reference-patterns' }
    ]
  }
]

const zhArchitectureSidebar = [
  {
    text: '总览',
    items: [{ text: '代码架构总览', link: '/architecture/' }]
  },
  {
    text: '基座与运维',
    items: [
      { text: '领域契约与状态机', link: '/architecture/Hearth-领域契约与状态机设计说明' },
      { text: '事件溯源与存储管理', link: '/architecture/Hearth-存储设计说明' },
      { text: '定时任务与后台周期', link: '/architecture/定时任务设计说明' },
      { text: '可观测性与首次引导', link: '/architecture/Hearth-可观测性与首次引导设计说明' },
      { text: '运行时操作账本与宿主生命周期', link: '/architecture/runtime-operations' }
    ]
  },
  {
    text: '执行主干',
    items: [
      { text: '任务执行调度器', link: '/architecture/Hearth-任务执行调度器设计说明' },
      { text: '模型接入与执行器适配', link: '/architecture/Hearth-模型接入与执行器适配设计说明' },
      { text: 'Agent 运行时', link: '/architecture/Hearth-Agent运行时设计说明' },
      { text: '工作区隔离与产物', link: '/architecture/Hearth-工作区隔离与产物设计说明' },
      { text: 'MCP 与任务委派', link: '/architecture/Hearth-MCP与任务委派设计说明' },
      { text: '意图识别与执行器选择', link: '/architecture/意图识别路由与执行器自动选择' }
    ]
  },
  {
    text: '认知与知识',
    items: [
      { text: '上下文管理', link: '/architecture/hearth-os-上下文管理设计' },
      { text: '知识本体与指代消解', link: '/architecture/Hearth-知识本体与指代消解设计说明' },
      { text: '数据源与联网', link: '/architecture/Hearth-数据源与联网设计说明' }
    ]
  },
  {
    text: '接入与治理',
    items: [
      { text: '服务组装与 API 接入', link: '/architecture/Hearth-服务组装与API接入设计说明' },
      { text: '判定、审批与安全', link: '/architecture/判定审批机制说明' }
    ]
  },
  {
    text: '交互与触达',
    items: [
      { text: '前端设计与实时事件桥', link: '/architecture/Hearth-前端架构设计说明' },
      { text: '渠道与设备接入', link: '/architecture/Hearth-渠道与设备接入设计说明' }
    ]
  }
]

const zhSidebar = {
  '/design/': zhDesignSidebar,
  '/research/': [
    {
      text: '调研',
      items: [
        { text: '执行器工具与提示词边界', link: '/research/执行器工具与提示词边界调研' }
      ]
    }
  ],
  '/architecture/': zhArchitectureSidebar,
  '/delivery/': [
    {
      text: '交付路线',
      items: [
        { text: '交付路线与实施计划', link: '/delivery/' },
        { text: '当前交付状态', link: '/delivery/status' },
        { text: '2026-11 验收报告', link: '/delivery/acceptance-2026-11' }
      ]
    },
    ...zhDeliveryStages
  ],
  '/evaluation/': [
    {
      text: '评测与结果',
      items: [
        { text: '评测总览', link: '/evaluation/' },
        { text: 'Wave 0 基线（2026-11-29）', link: '/evaluation/wave0-baseline' },
        {
          text: 'Native 30 题最终报告（2026-11-12）',
          link: '/evaluation/native-30-final-report-2026-11-12'
        },
        {
          text: 'Native 30 题基线（2026-11-11）',
          link: '/evaluation/native-30-baseline-2026-11-11'
        }
      ]
    },
    {
      text: '专项验证',
      items: [
        { text: '安全沙箱 conformance', link: '/evaluation/sandbox-conformance' },
        { text: '多模态端到端', link: '/evaluation/multimodal-e2e' },
        { text: 'Merge conformance', link: '/evaluation/merge-conformance' },
        { text: 'Soak 100', link: '/evaluation/soak-100' },
        { text: '工具选择', link: '/evaluation/tool-selection' },
        { text: '记忆 A/B', link: '/evaluation/memory-ab' },
        { text: 'Knip 基线', link: '/evaluation/knip-baseline-2026-11-29' },
        { text: '上下文指标 Prometheus 冒烟', link: '/evaluation/context-metrics-prometheus-smoke-2026-11-28' }
      ]
    },
    {
      text: '长跑记录',
      items: [
        { text: 'Harness 长跑 2026-11-20', link: '/evaluation/harness-longrun-2026-11-20' },
        { text: 'Harness 长跑 2026-11-21', link: '/evaluation/harness-longrun-2026-11-21' },
        { text: 'Harness 长跑 2026-11-23', link: '/evaluation/harness-longrun-2026-11-23' },
        { text: 'Harness 长跑 2026-11-25', link: '/evaluation/harness-longrun-2026-11-25' }
      ]
    }
  ],
  '/ops/': [
    {
      text: '运维与观测',
      items: [
        { text: '可观测性、Worker 与配额', link: '/ops/observability' },
        { text: '容量模型与 SLO', link: '/ops/capacity' }
      ]
    }
  ],
  '/evidence/': [
    {
      text: '证据与能力矩阵',
      items: [
        { text: '能力矩阵', link: '/evidence/capability-matrix' },
        { text: '证据索引', link: '/evidence/' },
        { text: 'Wave 0–4 执行记录', link: '/evidence/2026-11-29-wave-0-4' },
        { text: 'Wave 5–6 验证快照', link: '/evidence/2026-11-29-wave-5-6-verification' }
      ]
    }
  ],
  '/releases/': [
    {
      text: '发布',
      items: [
        { text: '0.9.0 发布说明', link: '/releases/0.9.0' },
        { text: '安装验收', link: '/releases/install-acceptance' }
      ]
    }
  ],
  '/log/': [
    {
      text: '开发日志',
      items: [
        { text: 'Day01 · 双语文档站上线', link: '/log/day-01' },
        { text: 'Day02 · 站点结构精简', link: '/log/day-02' },
        { text: 'Day03 · 阶段一 MVP 跑通', link: '/log/day-03' },
        { text: 'Day04 · 运行时就位与执行器收敛', link: '/log/day-04' },
        { text: 'Day05 · 首次运行、入口与邮件闭环', link: '/log/day-05' },
        { text: 'Day06 · 工作流、技能与评测控制台', link: '/log/day-06' },
        { text: 'Day07 · 目标证据、委派与个人上下文', link: '/log/day-07' },
        { text: 'Day08 · 通用执行内核与 native 评测', link: '/log/day-08' }
      ]
    }
  ],
  '/reference/': [
    {
      text: '附录',
      items: [
        { text: '附录总览', link: '/reference/' },
        { text: '日常使用与自用报告', link: '/reference/daily-use' },
        { text: '首次运行验证', link: '/reference/first-run' },
        { text: '构建、签名与发版', link: '/reference/releasing' },
        { text: '工程实施', link: '/reference/engineering' },
        { text: '评测 Agent（独立）', link: 'https://hearthproject.github.io/hearth-eval/' },
        { text: '风险与停止条件', link: '/reference/risks' },
        { text: '关键决策', link: '/reference/decisions' },
        { text: '架构决策记录 (ADR)', link: '/adr/' },
        { text: '混合模式与执行器矩阵', link: '/reference/mixed-modes' },
        { text: '自研与集成', link: '/reference/build-vs-integrate' },
        { text: '术语表', link: '/reference/glossary' },
        { text: '运行时常量', link: '/reference/runtime-constants' },
        { text: '默认清单', link: '/reference/checklists' },
        { text: '常见问题', link: '/reference/faq' },
        { text: '参与贡献', link: '/reference/contributing' },
        { text: '文档地图', link: '/reference/source-map' }
      ]
    }
  ]
}

const enSidebar = {
  '/en/design/': enDesignSidebar,
  '/en/architecture/': [
    {
      text: 'Code Architecture (中文)',
      items: [
        { text: 'About this section', link: '/en/architecture/' },
        { text: 'Open the Chinese overview', link: '/architecture/' }
      ]
    }
  ],
  '/en/delivery/': [
    {
      text: 'Delivery',
      items: [
        { text: 'Delivery Route & Implementation Plan', link: '/en/delivery/' },
        { text: 'Phase 2–6 Delivery Status', link: '/en/delivery/status' }
      ]
    },
    ...enDeliveryStages
  ],
  '/en/evaluation/': [
    {
      text: 'Evaluation and Results',
      items: [
        { text: 'Evaluation Overview', link: '/en/evaluation/' },
        {
          text: 'Native 30-case Final Report (2026-11-12)',
          link: '/evaluation/native-30-final-report-2026-11-12'
        },
        {
          text: 'Native 30-case Baseline (2026-11-11)',
          link: '/evaluation/native-30-baseline-2026-11-11'
        }
      ]
    }
  ],
  '/en/log/': [
    {
      text: 'Development Log',
      items: [
        { text: 'Day01 · Bilingual documentation launch', link: '/en/log/day-01' },
        { text: 'Day02 · Documentation structure cleanup', link: '/en/log/day-02' },
        { text: 'Day03 · Stage-one MVP runs end to end', link: '/en/log/day-03' },
        { text: 'Day04 · Runtime and executor convergence', link: '/en/log/day-04' },
        { text: 'Day05 · First run, entrances, and mail closure', link: '/en/log/day-05' },
        { text: 'Day06 · Workflows, skills, and the evaluation console', link: '/en/log/day-06' },
        { text: 'Day07 · Goal evidence, delegation, and personal context', link: '/en/log/day-07' },
        { text: 'Day08 · General execution kernel and native evaluation', link: '/en/log/day-08' }
      ]
    }
  ],
  '/en/reference/': [
    {
      text: 'Appendix',
      items: [
        { text: 'Appendix Overview', link: '/en/reference/' },
        { text: 'Daily Use and Self-Report', link: '/en/reference/daily-use' },
        { text: 'Build, Sign and Release', link: '/en/reference/releasing' },
        { text: 'Engineering', link: '/en/reference/engineering' },
        { text: 'Evaluation Agent (Standalone)', link: 'https://hearthproject.github.io/hearth-eval/' },
        { text: 'Risks and Stop Conditions', link: '/en/reference/risks' },
        { text: 'Key Decisions', link: '/en/reference/decisions' },
        { text: 'Build vs. Integrate', link: '/en/reference/build-vs-integrate' },
        { text: 'Glossary', link: '/en/reference/glossary' },
        { text: 'Default Checklists', link: '/en/reference/checklists' },
        { text: 'FAQ', link: '/en/reference/faq' },
        { text: 'Contributing', link: '/en/reference/contributing' },
        { text: 'Documentation Map', link: '/en/reference/source-map' }
      ]
    }
  ]
}

const zhSearchTranslations = {
  button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
  modal: {
    noResultsText: '没有找到结果',
    resetButtonTitle: '清除查询',
    footer: {
      selectText: '选择',
      navigateText: '切换',
      closeText: '关闭'
    }
  }
}

const enSearchTranslations = {
  button: { buttonText: 'Search docs', buttonAriaLabel: 'Search docs' },
  modal: {
    noResultsText: 'No results found',
    resetButtonTitle: 'Reset search',
    footer: {
      selectText: 'to select',
      navigateText: 'to navigate',
      closeText: 'to close'
    }
  }
}

const tokenize = (text: string) => {
  const normalized = text.toLowerCase()
  const tokens = normalized.match(/[a-z0-9_]+/g) ?? []
  const runs = normalized.match(/[\u3400-\u9fff]+/g) ?? []
  const cjk: string[] = []
  for (const run of runs) {
    for (let i = 0; i < run.length; i += 1) {
      cjk.push(run[i])
      if (i < run.length - 1) cjk.push(run.slice(i, i + 2))
    }
  }
  return [...tokens, ...cjk]
}

const searchOptions = (translations: typeof zhSearchTranslations) => ({
  provider: 'local' as const,
  options: {
    miniSearch: {
      options: { tokenize },
      searchOptions: { fuzzy: 0.2, prefix: true, boost: { title: 4, text: 1 } }
    },
    translations
  }
})

export default withMermaid(
  defineConfig({
    lang: 'zh-CN',
    title: 'Hearth',
    titleTemplate: ':title · Hearth',
    description:
      'Hearth 是一个单用户、自托管、长期驻留的个人 Agent OS。用持久执行、明确审批和可验证回执，把意图变成可靠的任务。',
    base: '/hearth-os/',
    srcExclude: ['brand/**'],
    cleanUrls: false,
    lastUpdated: true,
    head: [
      ['link', { rel: 'icon', type: 'image/svg+xml', href: '/hearth-os/logo.svg' }],
      ['meta', { name: 'theme-color', content: '#2f7fa8' }],
      ['meta', { property: 'og:type', content: 'website' }],
      ['meta', { property: 'og:title', content: 'Hearth — Personal Agent OS' }],
      [
        'meta',
        {
          property: 'og:description',
          content:
            'A self-hosted personal Agent OS for durable, auditable, and recoverable digital work.'
        }
      ],
      ['meta', { name: 'twitter:card', content: 'summary_large_image' }]
    ],
    sitemap: {
      hostname: 'https://hearthproject.github.io/hearth-os/'
    },
    themeConfig: {
      logo: { src: '/logo.svg', width: 28, height: 28 },
      siteTitle: 'Hearth',
      nav: zhNav,
      sidebar: zhSidebar,
      socialLinks: [
        { icon: 'github', link: 'https://github.com/hearthproject/hearth-os' }
      ],
      search: searchOptions(zhSearchTranslations),
      outline: { level: [2, 3], label: '本页目录' },
      docFooter: { prev: '上一篇', next: '下一篇' },
      lastUpdated: {
        text: '最后更新',
        formatOptions: { dateStyle: 'medium', timeStyle: 'short' }
      },
      editLink: {
        pattern: 'https://github.com/hearthproject/hearth-os/edit/main/docs/:path',
        text: '在 GitHub 上编辑此页'
      },
      footer: {
        message: '为长期运行的个人 Agent 而设计。',
        copyright: 'Apache-2.0 · Hearth Project'
      }
    },
    locales: {
      root: {
        label: '简体中文',
        lang: 'zh-CN',
        title: 'Hearth',
        description:
          'Hearth 是一个单用户、自托管、长期驻留的个人 Agent OS。用持久执行、明确审批和可验证回执，把意图变成可靠的任务。'
      },
      en: {
        label: 'English',
        lang: 'en-US',
        link: '/en/',
        title: 'Hearth',
        description:
          'Hearth is a single-user, self-hosted personal Agent OS for durable, auditable, and recoverable digital work.',
        themeConfig: {
          nav: enNav,
          sidebar: enSidebar,
          search: searchOptions(enSearchTranslations),
          outline: { level: [2, 3], label: 'On this page' },
          docFooter: { prev: 'Previous', next: 'Next' },
          lastUpdated: {
            text: 'Last updated',
            formatOptions: { dateStyle: 'medium', timeStyle: 'short' }
          },
          editLink: {
            pattern:
              'https://github.com/hearthproject/hearth-os/edit/main/docs/:path',
            text: 'Edit this page on GitHub'
          },
          footer: {
            message: 'Designed for a personal agent that runs for the long term.',
            copyright: 'Apache-2.0 · Hearth Project'
          }
        }
      }
    }
  })
)
