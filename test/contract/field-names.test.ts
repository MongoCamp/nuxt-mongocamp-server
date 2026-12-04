import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 3.2.0: field names that start with `$` (any depth) or contain `.` at the top level are refused (DOCUMENTS_CHECK_FIELD_NAMES, default
// on; `checkFieldNames` of a declaration wins)

describe.runIf(isInProcess())('field names', () => {
  const suffix = randomBytes(3).toString('hex')
  const plain = `names_plain_${suffix}`
  const declared = `names_declared_${suffix}`
  const allowed = `names_allowed_${suffix}`
  let server: ExtraServer
  let off: ExtraServer
  let token: string

  const call = (target: ExtraServer, method: string, path: string, body?: unknown, contentType = 'application/json') => fetch(`${target.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': contentType },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`

  beforeAll(async () => {
    server = await startExtraServer({})
    const schema = z.looseObject({})
    await server.core.use(collections([
      defineMongocampCollection({ name: declared, schema, owner: true, validation: 'warn' }),
      defineMongocampCollection({ name: allowed, schema, checkFieldNames: false }),
    ]))
    off = await startExtraServer({ DOCUMENTS_CHECK_FIELD_NAMES: false })
    token = await loginToken(adminCredentials, server.baseUrl)
  })
  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [plain, declared, allowed]) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    await server?.close()
    await off?.close()
  })

  it('refuses $ names at any depth and dotted top-level names in inserts, with the paths', async () => {
    for (const collection of [plain, declared]) {
      for (const [body, path] of [
        [{ felder: { $set: { x: 1 } } }, 'felder.$set'],
        [{ 'a.b': 1 }, 'a.b'],
        [{ $where: 'x' }, '$where'],
        [{ list: [{ ok: 1 }, { $bad: 1 }] }, 'list.1.$bad'],
      ] as const) {
        const response = await call(server, 'PUT', documents(collection), body)
        expect(response.status, JSON.stringify(body)).toBe(400)
        expect(await response.json()).toMatchObject({ code: 4010, issues: [{ path }] })
      }
    }
    expect(await withDatabase(db => db.collection(plain).countDocuments())).toBe(0)
  })

  it('stores nested objects, $ and dots in values, and Extended JSON values', async () => {
    const ok = await call(server, 'PUT', documents(plain), { felder: { a: { b: 1 } }, preis: '$5', host: 'a.b.c', at: { $date: '2026-01-01T00:00:00Z' }, nested: { 'x.y': 1 } })
    expect(ok.status, await ok.clone().text()).toBe(200)
  })

  it('checks replaces, the stored values of updates and many/insert; paths and operators of updates stay allowed', async () => {
    const id = ((await (await call(server, 'PUT', documents(plain), { felder: { alt: 1 }, items: [{ qty: 1 }] })).json()) as { insertedIds: string[] }).insertedIds[0]!
    expect((await call(server, 'PATCH', `${documents(plain)}/${id}`, { 'a.b': 1 })).status).toBe(400)
    const partial = await call(server, 'PATCH', `${documents(plain)}/${id}/partial`, { 'felder.neu': { $inc: 1 } })
    expect(partial.status).toBe(400)
    expect(await partial.json()).toMatchObject({ issues: [{ path: '$set.felder.neu.$inc' }] })
    expect((await call(server, 'PATCH', `${documents(plain)}/${id}/partial`, { $push: { items: { $each: [{ $q: 1 }] } } })).status).toBe(400)
    // dotted paths, positional paths, modifiers and numbers are fine
    expect((await call(server, 'PATCH', `${documents(plain)}/${id}/partial`, { $set: { 'felder.neu': 2, 'items.0.qty': 3 }, $inc: { zaehler: 1 }, $push: { tags: { $each: ['a'], $slice: -5 } } })).status).toBe(200)
    const many = await call(server, 'PUT', `${documents(plain)}/many/insert`, [{ ok: 1 }, { 'a.b': 1 }])
    expect(many.status).toBe(400)
    expect(await many.json()).toMatchObject({ issues: [{ path: '[1].a.b' }] })
  })

  it('checks the lines of an import', async () => {
    const response = await call(server, 'POST', `${documents(plain)}/import`, '{"ok":1}\n{"a":{"$x":1}}\n', 'application/x-ndjson')
    expect(response.status).toBe(400)
    expect(JSON.stringify(await response.json())).toContain('[line 2].a.$x')
  })

  it('stores such names with checkFieldNames: false or DOCUMENTS_CHECK_FIELD_NAMES=false', async () => {
    expect((await call(server, 'PUT', documents(allowed), { 'a.b': 1, 'c': { $d: 1 } })).status).toBe(200)
    const offToken = await loginToken(adminCredentials, off.baseUrl)
    const response = await fetch(`${off.baseUrl}${documents(plain)}`, { method: 'PUT', headers: { ...bearer(offToken), 'content-type': 'application/json' }, body: JSON.stringify({ 'x.y': 1 }) })
    expect(response.status).toBe(200)
  })
})
