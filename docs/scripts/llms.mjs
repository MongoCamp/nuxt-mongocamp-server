// 3.0.0 (plan 12 phase 35): llms.txt and llms-full.txt for the docs site (https://llmstxt.org): the pages with their titles and first
// sentence, grouped like the navigation, and all pages as one Markdown file for AI tools. Written to public/ before the build.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const site = 'https://mongocamp.github.io/nuxt-mongocamp-server'
const sections = [
  ['guide', 'Guide (Nuxt module)'],
  ['server', 'Server (REST API, declared collections, auth)'],
  ['extensions', 'Extensions (jobs, queue, webhooks, MCP, monitoring)'],
  ['tutorial', 'Tutorial'],
  ['migration', 'Migration'],
]

function pages(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => join(dir, entry.name))
    .sort((a, b) => (a.endsWith('index.md') ? -1 : b.endsWith('index.md') ? 1 : a.localeCompare(b)))
}

function describe(file) {
  const text = readFileSync(join(root, file), 'utf8').replace(/^---[\s\S]*?---\n/, '')
  const title = text.split('\n').find(line => line.startsWith('# '))?.slice(2).trim() ?? file
  const paragraph = text.split('\n\n').map(block => block.trim()).find(block => block !== '' && !/^[#:<|`>-]/.test(block) && !block.startsWith('!['))
  const sentence = paragraph?.replace(/\s+/g, ' ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').match(/^.+?[.:](?=\s|$)/)?.[0] ?? ''
  const url = `${site}/${relative(root, join(root, file)).replace(/index\.md$/, '').replace(/\.md$/, '')}`
  return { file, title, sentence, url, text }
}

const described = sections.map(([dir, label]) => ({ label, pages: pages(dir).map(describe) }))
const intro = describe('index.md')
const list = [
  '# MongoCamp',
  '',
  '> MongoDB over REST: a Nuxt module with an embedded server and a standalone server on Nitro 3 — typed declared collections (Standard Schema), behaviours (timestamps, owner, soft delete, versions, audit, drafts), access and field rules, Lucene filters, live updates, files, migrations, auth flows, a job queue, webhooks and an MCP endpoint.',
  '',
  `The REST API is described by the OpenAPI spec: ${site}/openapi.json`,
  '',
  ...described.flatMap(({ label, pages: entries }) => [`## ${label}`, '', ...entries.map(page => `- [${page.title}](${page.url})${page.sentence !== '' ? `: ${page.sentence}` : ''}`), '']),
].join('\n')
writeFileSync(join(root, 'public/llms.txt'), list)

const full = [
  `# MongoCamp documentation (${site})`,
  '',
  intro.text.trim(),
  ...described.flatMap(({ pages: entries }) => entries.map(page => `\n\n---\n\nSource: ${page.url}\n\n${page.text.trim()}`)),
].join('\n')
writeFileSync(join(root, 'public/llms-full.txt'), `${full}\n`)
console.log(`llms.txt: ${described.reduce((sum, section) => sum + section.pages.length, 0)} pages`)
