import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { MongoClient } from 'mongodb'
import { afterAll, describe, expect, it } from 'vitest'
import { createPage, setup } from '@nuxt/test-utils/e2e'

// 3.0.0 (plan 12 phase 23): AUTH_SESSIONS in a browser — the refresh token is an httpOnly cookie that scripts cannot read, the module's
// timer exchanges it (rotation) and the session survives several refreshes; logout ends it

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const database = `mongocamp_browser_sessions_${randomBytes(4).toString('hex')}`
process.env.E2E_DATABASE = database
process.env.E2E_AUTH_SESSIONS = 'true'
process.env.NUXT_PUBLIC_MONGOCAMP_TOKEN_REFRESH_INTERVAL = '1000'

await setup({ rootDir: fileURLToPath(new URL('../fixtures/embedded', import.meta.url)), browser: true, browserOptions: { type: 'chromium' } })

afterAll(async () => {
  const client = new MongoClient(mongoUrl)
  await client.db(database).dropDatabase().catch(() => undefined)
  await client.close()
})

describe('sessions in a browser', () => {
  it('rotates the refresh cookie with the timer, scripts cannot read it', async () => {
    const page = await createPage('/login')
    const refreshes: number[] = []
    page.on('response', (response) => {
      if (response.url().includes('/auth/refresh-token')) {
        refreshes.push(response.status())
      }
    })
    await page.click('#login')
    await page.waitForFunction(() => document.querySelector('#logged-in')?.textContent?.trim() === 'alice')
    const cookies = await page.context().cookies()
    const refresh = cookies.find(cookie => cookie.name === 'mongocamp_refresh')
    expect(refresh).toMatchObject({ httpOnly: true, sameSite: 'Strict' })
    expect(await page.evaluate(() => document.cookie)).not.toContain('mongocamp_refresh')
    await page.waitForTimeout(3500)
    expect(refreshes.length).toBeGreaterThanOrEqual(2)
    expect(refreshes.every(status => status === 200)).toBe(true)
    // rotated: the cookie is another one now
    const rotated = (await page.context().cookies()).find(cookie => cookie.name === 'mongocamp_refresh')
    expect(rotated?.value).not.toBe(refresh?.value)
    expect(await page.textContent('#logged-in')).toContain('alice')
    await page.close()
  })
})
