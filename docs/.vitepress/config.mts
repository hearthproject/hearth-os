import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'
import sidebar from './sidebar.mts'

const searchTranslations = {
  button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
  modal: {
    noResultsText: '没有找到结果',
    resetButtonTitle: '清除查询',
    footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' }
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
    translations: searchTranslations
  }
}

export default withMermaid(
  defineConfig({
    lang: 'zh-CN',
    title: 'Hearth OS 文档',
    titleTemplate: ':title · Hearth OS 文档',
    description: '单用户、自托管、可恢复的个人 Agent 运行时：产品设计、源码实现、开发、运维与证据。',
    base: '/hearth-os/',
    cleanUrls: false,
    lastUpdated: true,
    head: [
      ['link', { rel: 'icon', type: 'image/svg+xml', href: '/hearth-os/logo.svg' }],
      ['meta', { name: 'theme-color', content: '#2f7fa8' }],
      ['meta', { property: 'og:type', content: 'website' }],
      ['meta', { property: 'og:title', content: 'Hearth OS 文档' }],
      ['meta', { property: 'og:description', content: 'Hearth OS 的中文文档站：产品设计、源码实现、开发、运维与证据。' }],
      ['meta', { name: 'twitter:card', content: 'summary_large_image' }]
    ],
    sitemap: { hostname: 'https://hearthproject.github.io/hearth-os/' },
    themeConfig: {
      logo: { src: '/logo.svg', width: 28, height: 28 },
      returnToTopLabel: '回到顶部',
      sidebarMenuLabel: '文档目录',
      darkModeSwitchLabel: '外观',
      lightModeSwitchTitle: '切换到浅色模式',
      darkModeSwitchTitle: '切换到深色模式',
      langMenuLabel: '语言',
      skipToContentLabel: '跳到正文',
      externalLinkLabel: '在新窗口打开',
      siteTitle: 'Hearth OS 文档',
      nav: [
        { text: '开始使用', link: '/getting-started/', activeMatch: '^/getting-started/' },
        { text: '指南', link: '/guides/', activeMatch: '^/guides/' },
        { text: '架构', link: '/architecture/', activeMatch: '^/architecture/' },
        { text: '开发', link: '/development/', activeMatch: '^/development/' },
        { text: '运维', link: '/operations/', activeMatch: '^/operations/' },
        { text: '参考', link: '/reference/', activeMatch: '^/reference/' },
        { text: '证据', link: '/evidence/', activeMatch: '^/evidence/' },
        { text: '发布', link: '/releases/', activeMatch: '^/releases/' },
        { text: '归档', link: '/archive/', activeMatch: '^/archive/' }
      ],
      sidebar,
      socialLinks: [{ icon: 'github', link: 'https://github.com/hearthproject/hearth-os' }],
      search: searchOptions,
      outline: { level: [2, 3], label: '本页目录' },
      docFooter: { prev: '上一篇', next: '下一篇' },
      lastUpdated: { text: '最后更新', formatOptions: { dateStyle: 'medium', timeStyle: 'short' } },
      editLink: {
        pattern: 'https://github.com/hearthproject/hearth-os/edit/main/docs/:path',
        text: '在 GitHub 上编辑此页'
      },
      footer: {
        message: '单用户、自托管、可恢复的个人 Agent 运行时。',
        copyright: 'Apache-2.0 · Hearth Project'
      }
    }
  })
)


