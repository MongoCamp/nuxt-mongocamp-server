import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { MongoClient } from 'mongodb'
import { afterAll, describe, expect, it } from 'vitest'
import { $fetch, createPage, setup } from '@nuxt/test-utils/e2e'

// 3.0.0 (plan 12 phase 28): register → verify → login in a browser with useMongocampAuth (users of the database, AUTH_REGISTRATION=open,
// AUTH_REQUIRE_VERIFIED_EMAIL); the mail is read from a route of the fixture

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const database = `mongocamp_browser_flows_${randomBytes(4).toString('hex')}`
process.env.E2E_DATABASE = database
process.env.E2E_AUTH_FLOWS = 'true'

await setup({ rootDir: fileURLToPath(new URL('../fixtures/embedded', import.meta.url)), browser: true, browserOptions: { type: 'chromium' } })

afterAll(async () => {
  const client = new MongoClient(mongoUrl)
  await client.db(database).dropDatabase().catch(() => undefined)
  await client.close()
})

describe('auth flows in a browser', () => {
  it('registers, is refused before the verification, verifies by link and logs in', async () => {
    const email = `ada_${randomBytes(3).toString('hex')}@example.org`
    const page = await createPage('/register')
    await page.fill('#email', email)
    await page.fill('#new-password', 'ada-password-1')
    await page.click('#register')
    await page.waitForFunction(() => document.querySelector('#registered')?.textContent?.includes('check your mail'))

    let mail: { kind: string, to: string, token: string } | null = null
    for (let i = 0; i < 20 && mail?.to !== email; i++) {
      mail = await $fetch('/api/test-last-mail')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    expect(mail).toMatchObject({ kind: 'verify', to: email })

    // not verified yet: the login is refused
    await page.goto(page.url().replace(/\/register$/, '/login'))
    await page.fill('#user-id', email)
    await page.fill('#password', 'ada-password-1')
    const refused = page.waitForResponse(response => response.url().includes('/auth/login'))
    await page.click('#login')
    expect((await refused).status()).toBe(403)

    await page.goto(page.url().replace(/\/login$/, `/verify-email?token=${encodeURIComponent(mail!.token)}`))
    await page.waitForFunction(() => document.querySelector('#verified')?.textContent?.trim() === 'verified')

    await page.goto(page.url().replace(/\/verify-email.*$/, '/login'))
    await page.fill('#user-id', email)
    await page.fill('#password', 'ada-password-1')
    await page.click('#login')
    await page.waitForFunction(expected => document.querySelector('#logged-in')?.textContent?.trim() === expected, email)
    await page.close()
  })
})
