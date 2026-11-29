import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitepress'
import { useSidebar } from 'vitepress-openapi'

const spec = JSON.parse(readFileSync(new URL('../public/openapi.json', import.meta.url), 'utf8'))
const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

const repository = 'https://github.com/MongoCamp/nuxt-mongocamp-server'

const apiSidebar = useSidebar({ spec, linkPrefix: '/api/operations/' })

export default defineConfig({
  lang: 'en-US',
  title: 'MongoCamp',
  description: 'MongoDB over REST: a Nuxt module with an embedded server, and a standalone server, on Nitro 3.',
  base: '/nuxt-mongocamp-server/',
  cleanUrls: true,
  lastUpdated: true,

  head: [
    ['link', { rel: 'icon', href: '/nuxt-mongocamp-server/favicon.ico' }],
  ],

  // the operation pages of the REST API are one dynamic route: their title is the summary of the operation
  transformPageData(pageData) {
    if (pageData.params?.pageTitle) {
      pageData.title = pageData.params.pageTitle
    }
  },

  themeConfig: {
    logo: '/logo_without_text.png',
    search: { provider: 'local' },
    editLink: {
      pattern: `${repository}/edit/main/docs/:path`,
      text: 'Edit this page on GitHub',
    },
    socialLinks: [{ icon: 'github', link: repository }],
    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright © 2023-present MongoCamp Team',
    },

    nav: [
      { text: 'Guide', link: '/guide/', activeMatch: '/guide/' },
      { text: 'Server', link: '/server/', activeMatch: '/server/' },
      { text: 'Extensions', link: '/extensions/', activeMatch: '/extensions/' },
      { text: 'REST API', link: '/api/', activeMatch: '/api/' },
      {
        text: `v${version}`,
        items: [
          { text: 'Migration to 2.0', link: '/migration/to-2.0' },
          { text: 'Migration from Scala', link: '/migration/from-scala' },
          { text: 'Changelog', link: `${repository}/blob/main/CHANGELOG.md` },
        ],
      },
    ],

    sidebar: {
      '/guide/': [
        {
          text: 'Introduction',
          items: [
            { text: 'What is MongoCamp?', link: '/guide/' },
            { text: 'Getting Started', link: '/guide/getting-started' },
            { text: 'Coming from Mongoose', link: '/guide/coming-from-mongoose' },
          ],
        },
        {
          text: 'Nuxt Module',
          items: [
            { text: 'Module Options', link: '/guide/module-options' },
            { text: 'Authentication', link: '/guide/authentication' },
            { text: 'Client Composables', link: '/guide/client-composables' },
            { text: 'Server Composables', link: '/guide/server-composables' },
            { text: 'Extended JSON', link: '/guide/extended-json' },
          ],
        },
        {
          text: 'Development',
          items: [
            { text: 'Contributing', link: '/guide/development' },
          ],
        },
      ],
      '/server/': [
        {
          text: 'Server',
          items: [
            { text: 'Overview', link: '/server/' },
            { text: 'Standalone & Docker', link: '/server/standalone' },
            { text: 'Configuration', link: '/server/configuration' },
          ],
        },
        {
          text: 'API Behaviour',
          items: [
            { text: 'Documents & Types', link: '/server/documents' },
            { text: 'Declared Collections', link: '/server/declared-collections' },
            { text: 'Lucene Filters', link: '/server/filters' },
            { text: 'Paging & Counting', link: '/server/paging' },
            { text: 'Aggregation', link: '/server/aggregation' },
            { text: 'Import & Export', link: '/server/import-export' },
            { text: 'Collections & Indexes', link: '/server/collections' },
            { text: 'Users, Tokens & Grants', link: '/server/auth' },
            { text: 'Errors', link: '/server/errors' },
            { text: 'System Routes', link: '/server/system' },
          ],
        },
      ],
      '/extensions/': [
        {
          text: 'Extensions',
          items: [
            { text: 'Overview', link: '/extensions/' },
            { text: 'Events', link: '/extensions/events' },
            { text: 'Jobs', link: '/extensions/jobs' },
            { text: 'Custom Routes', link: '/extensions/routes' },
            { text: 'Request Logging & Metrics', link: '/extensions/monitoring' },
          ],
        },
      ],
      '/migration/': [
        {
          text: 'Migration',
          items: [
            { text: 'Migration to 2.0', link: '/migration/to-2.0' },
            { text: 'Migration from Scala', link: '/migration/from-scala' },
          ],
        },
      ],
      '/api/': [
        { text: 'REST API', items: [{ text: 'Overview', link: '/api/' }] },
        ...apiSidebar.generateSidebarGroups(),
      ],
    },
  },
})
