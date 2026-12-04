import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { $fetch, fetch, setup, useTestContext } from '@nuxt/test-utils/e2e'

// plan 06, phase 14: a production build of a Nuxt app with the embedded server, rendered on the server per request and user. Needs the
// local MongoDB (`MONGO_URL`, like the contract suite); the database is created and dropped by this file.

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const database = `mongocamp_e2e_${randomBytes(4).toString('hex')}`
process.env.E2E_DATABASE = database
const prefix = '/api/mongocamp-server'

await setup({ rootDir: fileURLToPath(new URL('../fixtures/embedded', import.meta.url)) })

afterAll(async () => {
  const client = new MongoClient(mongoUrl)
  await client.db(database).dropDatabase().catch(() => undefined)
  await client.close()
})

interface Session { token: string, profile: { user: string } }

async function login(userId: string, password: string): Promise<Session> {
  const result = await $fetch<{ authToken: string, userProfile: { user: string } }>(`${prefix}/auth/login`, { method: 'POST', body: { userId, password } })
  return { token: result.authToken, profile: result.userProfile }
}

/** The session cookie of the module (`useMongocampStorage`), as the browser would send it. */
const cookie = (session: Session) => `mongocamp-session=${encodeURIComponent(JSON.stringify(session))}`

describe('a Nuxt app with the embedded server', () => {
  let alice: Session
  let bob: Session
  beforeAll(async () => {
    alice = await login('alice', 'alice-password')
    bob = await login('bob', 'bob-password')
  })

  it('writes through a Nitro route with the server collection: owner and timestamps of the caller, validation', async () => {
    const created = await $fetch<{ insertedIds: string[] }>('/api/notes', { method: 'POST', body: { text: 'alice note' }, headers: { authorization: `Bearer ${alice.token}` } })
    expect(created.insertedIds).toHaveLength(1)
    await $fetch('/api/notes', { method: 'POST', body: { text: 'bob note' }, headers: { authorization: `Bearer ${bob.token}` } })
    const stored = await $fetch<Record<string, unknown>>(`${prefix}/mongodb/collections/notes/documents/${created.insertedIds[0]}`, { headers: { authorization: `Bearer ${alice.token}` } })
    expect(stored).toMatchObject({ text: 'alice note', owner: 'alice', createdAt: expect.anything() })
    const invalid = await fetch('/api/notes', { method: 'POST', body: JSON.stringify({ text: '' }), headers: { 'authorization': `Bearer ${alice.token}`, 'content-type': 'application/json' } })
    expect(invalid.status, await invalid.clone().text()).toBe(400)
  })

  it('renders each request with its own user, also when requests run at the same time', async () => {
    const render = async (session: Session) => (await fetch('/', { headers: { cookie: cookie(session) } })).text()
    const pages = await Promise.all(Array.from({ length: 6 }, (_, index) => render(index % 2 === 0 ? alice : bob)))
    for (const [index, html] of pages.entries()) {
      const [mine, theirs] = index % 2 === 0 ? ['alice', 'bob'] : ['bob', 'alice']
      expect(html, `request ${index}`).toContain(`${mine} note (${mine})`)
      expect(html, `request ${index}`).not.toContain(`${theirs} note`)
      expect(html).toMatch(new RegExp(`<p id="user">\\s*${mine}\\s*</p>`))
    }
    const anonymous = await (await fetch('/')).text()
    expect(anonymous).toMatch(/<p id="user">\s*anonymous\s*<\/p>/)
    expect(anonymous).not.toContain('note (')
  })

  it('serves the generated client in server code as useMongocampEventApi, the old name still works (2.8.0)', async () => {
    const answer = await $fetch<{ core: { name: string, version: string }, same: boolean }>('/api/server-version')
    expect(answer.core.name).toBe('@sfxcode/mongocamp-server-core')
    expect(answer.same).toBe(true)
  })

  it('generates the types of the declared collections', () => {
    const buildDir = useTestContext().nuxt!.options.buildDir
    const types = join(buildDir, 'types/mongocamp-collections.d.ts')
    expect(existsSync(types)).toBe(true)
    expect(readFileSync(types, 'utf8')).toContain('notes')
    // 2.10.0: the views of the declared collections are typed too
    expect(readFileSync(types, 'utf8')).toContain('interface MongocampCollectionViews')
  })

  it('applies the migrations of server/mongocamp/migrations at the start, once and in order; no seeds in production (2.11.0)', async () => {
    // the server starts with the first request
    await $fetch(`${prefix}/version`)
    const client = new MongoClient(mongoUrl)
    try {
      const db = client.db(database)
      expect(await db.collection('settings').find({}, { projection: { _id: 0 } }).toArray()).toEqual([{ key: 'welcome', text: 'hello', flagged: true }])
      const records = await db.collection('mc_migrations').find({}).sort({ _id: 1 }).toArray()
      expect(records.map(record => [record._id, record.error ?? null])).toEqual([['2026-12-01-welcome', null], ['2026-12-02-flag', null]])
      expect(records[0]).toMatchObject({ description: 'a welcome setting' })
      expect(await db.collection('tags').countDocuments()).toBe(0)
    }
    finally {
      await client.close()
    }
  })

  it('has no DevTools route in a production build (2.10.0)', async () => {
    // 3.0.0: the fixture has pages, an unknown path answers the 404 of Nuxt (JSON for a request without Accept: text/html)
    const response = await fetch('/__mongocamp_devtools/snapshot')
    expect(response.status).toBe(404)
  })
})
