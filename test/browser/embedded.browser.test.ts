import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { MongoClient } from 'mongodb'
import type { Page } from 'playwright-core'
import { afterAll, describe, expect, it } from 'vitest'
import { createPage, setup } from '@nuxt/test-utils/e2e'

// 3.0.0 (plan 12 phase 2): what only a browser shows — hydration, the revival of the SSR payload (ObjectId, Date), login with the token
// refresh timer, a live list across two pages. A production build of the embedded fixture, Chromium headless; needs the local MongoDB.

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const database = `mongocamp_browser_${randomBytes(4).toString('hex')}`
process.env.E2E_DATABASE = database
// below the minimum of the module option (5000), at runtime only: two refreshes within a test
process.env.NUXT_PUBLIC_MONGOCAMP_TOKEN_REFRESH_INTERVAL = '1000'

await setup({ rootDir: fileURLToPath(new URL('../fixtures/embedded', import.meta.url)), browser: true, browserOptions: { type: 'chromium' } })

afterAll(async () => {
  const client = new MongoClient(mongoUrl)
  await client.db(database).dropDatabase().catch(() => undefined)
  await client.close()
})

/** Console problems of a page: hydration mismatches and errors. */
function watchConsole(page: Page): string[] {
  const problems: string[] = []
  page.on('console', (message) => {
    // a 501 of the live route is the documented fallback to polling without a replica set
    if ((message.type() === 'error' && !message.text().includes('status of 501')) || /hydration/i.test(message.text())) {
      problems.push(`${message.type()}: ${message.text()}`)
    }
  })
  page.on('pageerror', error => problems.push(`pageerror: ${error.message}`))
  return problems
}

async function loginIn(page: Page): Promise<void> {
  await page.goto(page.url().replace(/\/[^/]*$/, '/login'), { waitUntil: 'networkidle' })
  await page.click('#login')
  await page.waitForFunction(() => document.querySelector('#logged-in')?.textContent?.trim() === 'alice')
}

describe('the embedded fixture in a browser', () => {
  it('logs in, refreshes the token while logged in, renders and revives the payload without hydration errors', async () => {
    const page = await createPage('/login')
    const problems = watchConsole(page)
    const refreshes: string[] = []
    page.on('request', (request) => {
      if (request.url().includes('/auth/token/refresh')) {
        refreshes.push(request.url())
      }
    })
    await loginIn(page)
    await page.waitForTimeout(2500)
    expect(refreshes.length).toBeGreaterThanOrEqual(2)

    // a note to render: through the API in the browser, with the token of the session
    await page.goto(page.url().replace(/\/login$/, '/live'))
    await page.waitForFunction(() => ['live', 'polling'].includes(document.querySelector('#status')?.textContent?.trim() ?? ''))
    await page.fill('#text', 'first note')
    await page.click('#add')
    await page.waitForFunction(() => [...document.querySelectorAll('#live li')].some(item => item.textContent?.includes('first note')))

    await page.goto(page.url().replace(/\/live$/, '/revival'), { waitUntil: 'networkidle' })
    expect(await page.textContent('#count')).toContain('1')
    await page.waitForFunction(() => document.querySelector('#types')?.textContent?.trim() !== 'pending')
    expect((await page.textContent('#types'))?.trim()).toBe('ObjectId/Date')
    expect(problems).toEqual([])
    await page.close()
  })

  it('shows a note added on another page in the live list', async () => {
    const first = await createPage('/login')
    await loginIn(first)
    await first.goto(first.url().replace(/\/login$/, '/live'))
    await first.waitForFunction(() => ['live', 'polling'].includes(document.querySelector('#status')?.textContent?.trim() ?? ''))
    const problems = watchConsole(first)

    // a second page (its own browser context), the same user
    const second = await createPage('/login')
    await loginIn(second)
    await second.goto(first.url())
    await second.waitForFunction(() => ['live', 'polling'].includes(document.querySelector('#status')?.textContent?.trim() ?? ''))
    await second.fill('#text', 'from the second page')
    await second.click('#add')

    await first.waitForFunction(() => [...document.querySelectorAll('#live li')].some(item => item.textContent?.includes('from the second page')), undefined, { timeout: 10_000 })
    expect(problems).toEqual([])
    await second.close()
    await first.close()
  })
})
