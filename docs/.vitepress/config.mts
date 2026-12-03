import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'

const zhNav = [
  { text: '全部文档', link: '/全部文档', activeMatch: '^/全部文档' },
  {
    text: '设计与实现',
    items: [
      { text: '产品设计', link: '/design/', activeMatch: '^/design/' },
      { text: '代码架构', link: '/architecture/', activeMatch: '^/architecture/' },
      { text: '架构决策记录', link: '/adr/', activeMatch: '^/adr/' }
    ]
  },
  {
    text: '状态与证据',
    items: [
      { text: '当前交付状态', link: '/delivery/status', activeMatch: '^/delivery/' },
      { text: '评测与验证', link: '/evaluation/', activeMatch: '^/evaluation/' },
      { text: '能力证据', link: '/evidence/capability-matrix', activeMatch: '^/evidence/' },
      { text: '技术报告', link: '/reports/technical-report', activeMatch: '^/reports/' }
    ]
  },
  {
    text: '运行与发布',
    items: [
      { text: '运行指南', link: '/guides/基准测试说明', activeMatch: '^/guides/' },
      { text: '运维与观测', link: '/ops/observability', activeMatch: '^/ops/' },
      { text: '发布说明', link: '/releases/0.9.0', activeMatch: '^/releases/' }
    ]
  },
  {
    text: '附录',
    items: [
      { text: '仓库文档', link: '/project/', activeMatch: '^/project/' },
      { text: '参考资料', link: '/reference/', activeMatch: '^/reference/' },
      { text: '安全说明', link: '/security/threat-model', activeMatch: '^/security/' },
      { text: '品牌规范', link: '/brand/', activeMatch: '^/brand/' }
    ]
  }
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
      { text: '内置 Agent 运行时', link: '/design/native-agent-runtime' },
      { text: '单 Agent 与团队模式', link: '/design/agent-modes' },
      { text: '执行器原生团队模式', link: '/design/executor-team-modes' },
      { text: 'Team v2 合并契约', link: '/design/team-merge' },
      { text: 'Windows 原生沙箱', link: '/design/sandbox' },
      { text: '编码任务执行框架', link: '/design/coding-harness' },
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
      { text: '个人上下文', link: '/design/personal-context' },
      { text: '记忆', link: '/design/memory' },
      { text: '工具目录、Token 预算与记忆运行时', link: '/design/tool-memory-runtime' },
      { text: '资料库与检索', link: '/design/knowledge' },
      { text: '上下文压缩', link: '/design/context-compaction' },
      { text: '对话上下文压缩', link: '/design/conversation-context' },
      { text: '多模态消息与工具输出', link: '/design/multimodal' },
      { text: '浏览器自动化', link: '/design/browser' },
      { text: '评估与成本', link: '/design/evaluation' },
      { text: '可观测性', link: '/design/observability' },
      { text: '数据、备份与运维', link: '/design/operations' },
      { text: 'Windows 桌面版', link: '/design/desktop' }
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

const zhProjectSidebar = [
  {
    text: '仓库入口与包级文档',
    items: [
      { text: 'Hearth OS 项目说明', link: '/project/' },
      { text: '参与开发', link: '/project/contributing' },
      { text: '安全策略', link: '/project/security' },
      { text: '版本变更记录', link: '/project/changelog' },
      { text: '拉取请求说明', link: '/project/pull-request-template' },
      { text: '桌面资源目录', link: '/project/desktop-resources' },
      { text: '终端基准夹具', link: '/project/terminal-mini' },
      { text: 'Harbor 接入', link: '/project/harbor' },
      { text: 'Agent 运行时包', link: '/project/agent-runtime' },
      { text: '基准测试脚本', link: '/project/benchmark-tools' }
    ]
  }
]

const zhSecuritySidebar = [
  {
    text: '安全说明',
    items: [{ text: 'Hearth 威胁模型', link: '/security/threat-model' }]
  }
]

const zhBrandSidebar = [
  {
    text: '品牌规范',
    items: [{ text: '品牌标志使用说明', link: '/brand/' }]
  }
]

const zhSidebar = {
  '/design/': zhDesignSidebar,
  '/architecture/': zhArchitectureSidebar,
  '/delivery/': [
    {
      text: '交付状态',
      items: [
        { text: '当前交付状态', link: '/delivery/status' },
        { text: '版本范围与路线', link: '/delivery/' }
      ]
    }
  ],
  '/evaluation/': [
    {
      text: '评测与验证',
      items: [
        { text: '评测总览', link: '/evaluation/' },
        { text: '长跑验收矩阵（2026-12-02）', link: '/evaluation/harness-longrun-2026-12-02' }
      ]
    }
  ],
  '/evidence/': [
    {
      text: '能力证据',
      items: [
        { text: '能力证据矩阵', link: '/evidence/capability-matrix' },
        { text: '证据索引', link: '/evidence/' },
        { text: '意见补强完成审计（2026-12-02）', link: '/evidence/opinion-completion-2026-11-30' }
      ]
    }
  ],
  '/reports/': [
    {
      text: '技术报告',
      items: [
        { text: '可恢复 Agent 运行时技术报告', link: '/reports/technical-report' },
        { text: '持久执行与崩溃恢复', link: '/reports/durable-execution' },
        { text: 'Cassette 重放', link: '/reports/cassette-replay' },
        { text: 'Docker 沙箱试运行', link: '/reports/docker-pilot' },
        { text: 'GPU 感知调度与背压', link: '/reports/gpu-aware-scheduling' },
        { text: '2026-12-03 本机评测执行结果', link: '/reports/on-machine-evaluation-2026-12-03' }
      ]
    }
  ],
  '/guides/': [
    {
      text: '运行指南',
      items: [
        { text: '基准测试说明', link: '/guides/基准测试说明' },
        { text: '八分钟离线演示', link: '/guides/八分钟离线演示' }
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
  '/releases/': [
    {
      text: '发布',
      items: [
        { text: '0.9.0 发布说明', link: '/releases/0.9.0' },
        { text: '安装包验收', link: '/releases/install-acceptance' }
      ]
    }
  ],
  '/reference/': [
    {
      text: '附录',
      items: [
        { text: '附录总览', link: '/reference/' },
        { text: '工程实施', link: '/reference/engineering' },
        { text: '构建、签名与发版', link: '/reference/releasing' },
        { text: '风险与停止条件', link: '/reference/risks' },
        { text: '关键决策', link: '/reference/decisions' },
        { text: '自研与集成', link: '/reference/build-vs-integrate' },
        { text: '混合模式与执行器矩阵', link: '/reference/mixed-modes' },
        { text: '日常使用', link: '/reference/daily-use' },
        { text: '首次运行验证', link: '/reference/first-run' },
        { text: '术语表', link: '/reference/glossary' },
        { text: '运行时常量', link: '/reference/runtime-constants' },
        { text: '默认清单', link: '/reference/checklists' },
        { text: '常见问题', link: '/reference/faq' },
        { text: '参与贡献', link: '/reference/contributing' },
        { text: '文档地图', link: '/reference/source-map' }
      ]
    }
  ],

  '/project/': zhProjectSidebar,
  '/security/': zhSecuritySidebar,
  '/brand/': zhBrandSidebar,
  '/adr/': [
    {
      text: '架构决策记录',
      items: [
        { text: '决策记录总览', link: '/adr/' },
        { text: 'ADR-0001 · SQLite 本地优先', link: '/adr/0001-sqlite-local-first' },
        { text: 'ADR-0002 · 外部副作用操作账本', link: '/adr/0002-operation-ledger' },
        { text: 'ADR-0003 · 内容寻址 Cassette', link: '/adr/0003-cassette-replay' },
        { text: 'ADR-0004 · 权限配置即代码', link: '/adr/0004-permission-profiles' },
        { text: 'ADR-0005 · 跨平台沙箱', link: '/adr/0005-cross-platform-sandbox' },
        { text: 'ADR-0006 · 运行时与评测分仓', link: '/adr/0006-os-eval-split' },
        { text: 'ADR-0007 · 结果型验证', link: '/adr/0007-result-based-verification' },
        { text: 'ADR-0008 · 基准证据来源', link: '/adr/0008-benchmark-provenance' },
        { text: 'ADR-0009 · 多执行器共享状态机', link: '/adr/0009-multi-executor-state' },
        { text: 'ADR-0010 · 重构顺序', link: '/adr/0010-refactor-sequence' }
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

const searchOptions = {
  provider: 'local' as const,
  options: {
    miniSearch: {
      options: { tokenize },
      searchOptions: { fuzzy: 0.2, prefix: true, boost: { title: 4, text: 1 } }
    },
    translations: zhSearchTranslations
  }
}

export default withMermaid(
  defineConfig({
    lang: 'zh-CN',
    title: 'Hearth',
    titleTemplate: ':title · Hearth OS 文档',
    description:
      'Hearth 是一个单用户、自托管、长期驻留的个人 Agent OS。用持久执行、明确审批和可验证回执，把意图变成可靠的任务。',
    base: '/hearth-os/',
    cleanUrls: false,
    lastUpdated: true,
    head: [
      ['link', { rel: 'icon', type: 'image/svg+xml', href: '/hearth-os/logo.svg' }],
      ['meta', { name: 'theme-color', content: '#2f7fa8' }],
      ['meta', { property: 'og:type', content: 'website' }],
      ['meta', { property: 'og:title', content: 'Hearth OS 中文文档' }],
      [
        'meta',
        {
          property: 'og:description',
          content: 'Hearth OS 的设计、源码架构、交付状态、评测证据与运行指南。'
        }
      ],
      ['meta', { name: 'twitter:card', content: 'summary_large_image' }]
    ],
    sitemap: {
      hostname: 'https://hearthproject.github.io/hearth-os/'
    },
    themeConfig: {
      logo: { src: '/logo.svg', width: 28, height: 28 },
      siteTitle: 'Hearth OS 文档',
      nav: zhNav,
      sidebar: zhSidebar,
      socialLinks: [
        { icon: 'github', link: 'https://github.com/hearthproject/hearth-os' }
      ],
      search: searchOptions,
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
    }
  })
)
