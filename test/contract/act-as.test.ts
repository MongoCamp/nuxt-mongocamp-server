import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ActAsHeader, collections, defineMongocampCollection, KeepTimestampsHeader } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.7.0: an administrator acts for a user (X-AUTH-ACT-AS) — the behaviours see that user, the rights stay the administrator's — and
// timestamps.preserveOnInsert keeps the values an administrator's insert sends (restores, imports)

describe.runIf(isInProcess())('act as a user', () => {
  const suffix = randomBytes(3).toString('hex')
  const notes = `actas_notes_${suffix}`
  const stamped = `actas_stamped_${suffix}`
  const owned = `actas_owned_${suffix}`
  const maintained = `actas_maintained_${suffix}`
  const audited = `actas_audited_${suffix}`
  const restoredTime = `actas_restored_time_${suffix}`
  const restoredCounter = `actas_restored_counter_${suffix}`
  const role = `actas_role_${suffix}`
  const alice = { user: `actas_alice_${suffix}`, password: 'actas-alice-password' }
  const bob = { user: `actas_bob_${suffix}`, password: 'actas-bob-password' }
  const carol = { user: `actas_carol_${suffix}`, password: 'actas-carol-password' }
  const metaData = { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy', updatedBy: 'metaData.updatedBy' }
  let server: ExtraServer
  const tokens: Record<string, string> = {}

  const call = (who: string, method: string, path: string, body?: unknown, actAs?: string, keepTimestamps = false) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(tokens[who]!), 'content-type': 'application/json', ...(actAs !== undefined ? { [ActAsHeader]: actAs } : {}), ...(keepTimestamps ? { [KeepTimestampsHeader]: 'true' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`
  const stored = (collection: string, id: string) => withDatabase(db => db.collection(collection).findOne({ _id: new ObjectId(id) }))
  const insertAs = async (actAs: string, collection: string, document: Record<string, unknown>): Promise<string> => {
    const response = await call('admin', 'PUT', documents(collection), document, actAs)
    expect(response.status).toBe(200)
    return (await response.json()).insertedIds[0] as string
  }

  beforeAll(async () => {
    server = await startExtraServer({})
    const schema = z.looseObject({ text: z.string() })
    await server.core.use(collections([
      defineMongocampCollection({ name: notes, schema, timestamps: { ...metaData, preserveOnInsert: true }, owner: true, versioned: { mode: 'timestamp' } }),
      defineMongocampCollection({ name: stamped, schema, timestamps: metaData }),
      defineMongocampCollection({ name: owned, schema, owner: { field: 'metaData.createdBy', preserveOnInsert: true } }),
      defineMongocampCollection({ name: maintained, schema, timestamps: { ...metaData, preserveOnUpdate: true }, versioned: { mode: 'timestamp' } }),
      defineMongocampCollection({ name: audited, schema, owner: true, audit: true }),
      defineMongocampCollection({ name: restoredTime, schema, timestamps: { ...metaData, preserveOnInsert: true, preserveOnUpdate: true }, versioned: { mode: 'timestamp' }, audit: true, owner: { field: 'metaData.createdBy' } }),
      defineMongocampCollection({ name: restoredCounter, schema, timestamps: metaData, versioned: true, audit: true, owner: { field: 'metaData.createdBy' } }),
    ]))
    tokens.admin = await loginToken(adminCredentials, server.baseUrl)
    // alice and bob have no grant at all: they reach the collection only through the administrator acting for them
    for (const [key, credentials] of [['alice', alice], ['bob', bob]] as const) {
      expect((await call('admin', 'PUT', '/admin/users', { userId: credentials.user, password: credentials.password, roles: [] })).status).toBe(200)
      tokens[key] = await loginToken(credentials, server.baseUrl)
    }
    const grants = [notes, stamped, owned, maintained].map(name => ({ name, read: true, write: true, administrate: false, grantType: 'COLLECTION' }))
    expect((await call('admin', 'PUT', '/admin/roles', { name: role, isAdmin: false, collectionGrants: grants })).status).toBe(200)
    expect((await call('admin', 'PUT', '/admin/users', { userId: carol.user, password: carol.password, roles: [role] })).status).toBe(200)
    tokens.carol = await loginToken(carol, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [notes, stamped, owned, maintained, audited, restoredTime, restoredCounter]) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    for (const credentials of [alice, bob, carol]) {
      await call('admin', 'DELETE', `/admin/users/${credentials.user}`).catch(() => undefined)
    }
    await call('admin', 'DELETE', `/admin/roles/${role}`).catch(() => undefined)
    await server?.close()
  })

  it('scopes the history, withDeleted, copy and clear to the user acted for; the record names the administrator (3.1.1)', async () => {
    const id = await insertAs(alice.user, audited, { text: 'alice-audited' })
    const history = (actAs?: string) => call('admin', 'GET', `${documents(audited)}/${id}/history`, undefined, actAs)
    let records: Array<{ user: string, actedBy?: string, operation: string }> = []
    for (let attempt = 0; attempt < 50 && records.length === 0; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 20))
      records = await (await history(alice.user)).json() as typeof records
    }
    expect(records).toMatchObject([{ operation: 'insert', user: alice.user, actedBy: adminCredentials.user }])
    // another user acted for: neither the document history nor the collection history nor the deleted documents
    expect((await call('admin', 'GET', `${documents(audited)}/${id}`, undefined, bob.user)).status).toBe(404)
    expect((await history(bob.user)).status).toBe(404)
    expect((await call('admin', 'GET', `/mongodb/collections/${audited}/history`, undefined, bob.user)).status).toBe(403)
    expect((await call('admin', 'GET', `/mongodb/collections/${audited}/history`, undefined, alice.user)).status).toBe(403)
    expect((await call('admin', 'GET', `${documents(audited)}?withDeleted=true`, undefined, bob.user)).status).toBe(403)
    expect((await call('admin', 'POST', `/mongodb/collections/${audited}/copy`, { target: `${audited}_copy` }, bob.user)).status).toBe(403)
    expect((await call('admin', 'DELETE', `/mongodb/collections/${audited}/clear`, undefined, bob.user)).status).toBe(403)
    // the administrator itself still sees all of it
    expect((await history()).status).toBe(200)
    expect((await call('admin', 'GET', `/mongodb/collections/${audited}/history`)).status).toBe(200)
    expect(await withDatabase(db => db.collection(audited).countDocuments())).toBe(1)
  })

  it.each([['timestamp', () => restoredTime, 'metaData.updated'], ['counter', () => restoredCounter, '_v']] as const)('restores versions from the history with versioned mode %s (3.2.1)', async (_mode, name, versionPath) => {
    const collection = name()
    const id = await insertAs(alice.user, collection, { text: 'v1' })
    const version = async () => {
      const document = await stored(collection, id) as Record<string, unknown>
      return versionPath.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown>)?.[key], document)
    }
    const changedVersion = (before: unknown, after: unknown) => before instanceof Date ? (after as Date).getTime() > before.getTime() : (after as number) > (before as number)
    await new Promise(resolve => setTimeout(resolve, 5))
    const sent = versionPath === '_v' ? { _v: await version() } : { metaData: { updated: { $date: (await version() as Date).toISOString() } } }
    const patched = await call('admin', 'PATCH', `${documents(collection)}/${id}/partial`, { text: 'v2', ...sent }, alice.user)
    expect(patched.status, await patched.clone().text()).toBe(200)
    let records: Array<{ _id: { $oid: string }, operation: string }> = []
    for (let attempt = 0; attempt < 50 && records.length < 2; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 20))
      records = await (await call('admin', 'GET', `${documents(collection)}/${id}/history`, undefined, alice.user)).json() as typeof records
    }
    const insert = records.find(record => record.operation === 'insert')!
    const update = records.find(record => record.operation === 'update')!

    let before = await version()
    await new Promise(resolve => setTimeout(resolve, 5))
    const restored = await call('admin', 'POST', `${documents(collection)}/${id}/history/${insert._id.$oid}/restore`, undefined, alice.user)
    expect(restored.status, await restored.clone().text()).toBe(200)
    expect(await stored(collection, id)).toMatchObject({ text: 'v1' })
    expect(changedVersion(before, await version())).toBe(true)

    // the state before the update is v1 as well: first back to v2 with the after state of the update
    before = await version()
    await new Promise(resolve => setTimeout(resolve, 5))
    expect((await call('admin', 'POST', `${documents(collection)}/${id}/history/${update._id.$oid}/restore`, undefined, alice.user)).status).toBe(200)
    expect(await stored(collection, id)).toMatchObject({ text: 'v2' })
    expect(changedVersion(before, await version())).toBe(true)
    expect((await call('admin', 'POST', `${documents(collection)}/${id}/history/${update._id.$oid}/restore?state=before`, undefined, alice.user)).status).toBe(200)
    expect(await stored(collection, id)).toMatchObject({ text: 'v1', metaData: { createdBy: alice.user } })
  })

  it('writes and reads as the user the administrator acts for (owner, timestamps)', async () => {
    const id = await insertAs(alice.user, notes, { text: 'alice-note' })
    expect(await stored(notes, id)).toMatchObject({ text: 'alice-note', metaData: { createdBy: alice.user, updatedBy: alice.user } })
    const read = async (actAs: string) => ((await (await call('admin', 'GET', documents(notes), undefined, actAs)).json()) as Array<{ text: string }>).map(document => document.text)
    expect(await read(alice.user)).toEqual(['alice-note'])
    expect(await read(bob.user)).toEqual([])
    expect((await call('admin', 'GET', `${documents(notes)}/${id}`, undefined, bob.user)).status).toBe(404)
    expect((await call('admin', 'PATCH', `${documents(notes)}/${id}/partial`, { text: 'bob was here' }, bob.user)).status).toBe(404)
    expect((await call('admin', 'DELETE', `${documents(notes)}/${id}`, undefined, bob.user)).status).toBe(404)
    // without the header the administrator is an administrator (adminBypass)
    expect((await call('admin', 'GET', `${documents(notes)}/${id}`)).status).toBe(200)
  })

  it('keeps the rights the administrator\'s: the users themselves have no grant', async () => {
    expect((await call('alice', 'GET', documents(notes))).status).toBe(403)
  })

  it('refuses the header from a caller that is no administrator, and an unknown user', async () => {
    expect((await call('carol', 'GET', documents(notes), undefined, alice.user)).status).toBe(403)
    expect((await call('admin', 'GET', documents(notes), undefined, `nobody_${suffix}`)).status).toBe(401)
    // an empty header is no act-as
    expect((await call('admin', 'GET', documents(notes), undefined, ' ')).status).toBe(200)
  })

  it('checks the version (timestamp mode) for the acting user and stamps the change with that user', async () => {
    const id = await insertAs(alice.user, notes, { text: 'versioned' })
    const version = ((await (await call('admin', 'GET', `${documents(notes)}/${id}?extendedJson=plain`, undefined, alice.user)).json()) as { metaData: { updated: string } }).metaData.updated
    const stale = new Date(Date.parse(version) - 60_000).toISOString()
    const conflict = await call('admin', 'PATCH', `${documents(notes)}/${id}/partial`, { text: 'stale', metaData: { updated: stale } }, alice.user)
    expect(conflict.status).toBe(409)
    const ok = await call('admin', 'PATCH', `${documents(notes)}/${id}/partial`, { text: 'fresh', metaData: { updated: version } }, alice.user)
    expect(ok.status).toBe(200)
    const after = await stored(notes, id)
    expect(after).toMatchObject({ text: 'fresh', metaData: { createdBy: alice.user, updatedBy: alice.user } })
    expect((after!.metaData as { updated: Date }).updated.getTime()).toBeGreaterThan(Date.parse(version) - 1)
  })

  it('keeps the sent timestamps of an administrator\'s insert with preserveOnInsert, and stamps the missing ones', async () => {
    const created = '2020-05-06T07:08:09.000Z'
    const id = await insertAs(alice.user, notes, { text: 'restored', metaData: { created, updated: created, createdBy: alice.user, updatedBy: alice.user } })
    const document = await stored(notes, id)
    expect(document!.metaData).toEqual({ created: new Date(created), updated: new Date(created), createdBy: alice.user, updatedBy: alice.user })

    const partly = await insertAs(alice.user, notes, { text: 'partly', metaData: { created } })
    const partlyStored = (await stored(notes, partly))!.metaData as Record<string, unknown>
    expect(partlyStored.created).toEqual(new Date(created))
    expect((partlyStored.updated as Date).getTime()).toBeGreaterThan(Date.parse(created))
    expect(partlyStored.createdBy).toBe(alice.user)

    // the same insert as the administrator itself (no act-as) keeps them too
    const own = await call('admin', 'PUT', documents(notes), { text: 'admin-import', metaData: { created, createdBy: alice.user } })
    expect((await stored(notes, (await own.json()).insertedIds[0]))!.metaData).toMatchObject({ created: new Date(created), createdBy: alice.user })
  })

  it('strips the sent timestamps of every other caller, and without preserveOnInsert', async () => {
    const created = '2020-05-06T07:08:09.000Z'
    const byCarol = await call('carol', 'PUT', documents(notes), { text: 'carol', metaData: { created, createdBy: alice.user } })
    expect(byCarol.status).toBe(200)
    const carolStored = (await stored(notes, (await byCarol.json()).insertedIds[0]))!.metaData as Record<string, unknown>
    expect(carolStored.createdBy).toBe(carol.user)
    expect((carolStored.created as Date).getTime()).toBeGreaterThan(Date.parse(created))

    const id = await insertAs(alice.user, stamped, { text: 'no-preserve', metaData: { created, createdBy: bob.user } })
    const plain = (await stored(stamped, id))!.metaData as Record<string, unknown>
    expect(plain.createdBy).toBe(alice.user)
    expect((plain.created as Date).getTime()).toBeGreaterThan(Date.parse(created))
  })

  it('keeps the owner an administrator\'s insert sends with owner.preserveOnInsert, else the user of the request owns it', async () => {
    const ownerOf = async (id: string) => ((await stored(owned, id))!.metaData as { createdBy?: string } | undefined)?.createdBy
    const insert = async (who: string, document: Record<string, unknown>, actAs?: string) => {
      const response = await call(who, 'PUT', documents(owned), document, actAs)
      expect(response.status).toBe(200)
      return (await response.json()).insertedIds[0] as string
    }
    expect(await ownerOf(await insert('admin', { text: 'import', metaData: { createdBy: bob.user } }))).toBe(bob.user)
    expect(await ownerOf(await insert('admin', { text: 'import-no-owner' }))).toBe(adminCredentials.user)
    expect(await ownerOf(await insert('admin', { text: 'acting-no-owner' }, alice.user))).toBe(alice.user)
    expect(await ownerOf(await insert('carol', { text: 'carol', metaData: { createdBy: bob.user } }))).toBe(carol.user)
    // a write keeps the stored owner, whatever it sends
    const id = await insert('admin', { text: 'owned-by-bob', metaData: { createdBy: bob.user } })
    expect((await call('admin', 'PATCH', `${documents(owned)}/${id}/partial`, { text: 'changed', metaData: { createdBy: alice.user } }, bob.user)).status).toBe(200)
    expect(await ownerOf(id)).toBe(bob.user)
    expect((await call('admin', 'PATCH', `${documents(owned)}/${id}/partial`, { text: 'not alice' }, alice.user)).status).toBe(404)
  })

  it('keeps the change fields a maintenance write sends with preserveOnUpdate and X-MONGOCAMP-KEEP-TIMESTAMPS (2.8.0)', async () => {
    const id = await insertAs(alice.user, maintained, { text: 'draft' })
    const read = async () => ((await (await call('admin', 'GET', `${documents(maintained)}/${id}?extendedJson=plain`, undefined, alice.user)).json()) as { text: string, metaData: { updated: string, updatedBy: string } })
    const version = (await read()).metaData.updated
    // a script acting for alice marks its write and keeps the change time: checked against the version, which does not advance
    const script = await call('admin', 'PATCH', `${documents(maintained)}/${id}/partial`, { text: 'converted', metaData: { updated: version, updatedBy: 'script:convert' } }, alice.user, true)
    expect(script.status).toBe(200)
    expect((await read())).toMatchObject({ text: 'converted', metaData: { updated: version, updatedBy: 'script:convert' } })
    // an edit that started before the script still saves (same version); a normal write stamps and advances the version
    await new Promise(resolve => setTimeout(resolve, 5))
    const edit = await call('admin', 'PATCH', `${documents(maintained)}/${id}/partial`, { text: 'edited', metaData: { updated: version } }, alice.user)
    expect(edit.status).toBe(200)
    const edited = await read()
    expect(edited.metaData.updatedBy).toBe(alice.user)
    expect(Date.parse(edited.metaData.updated)).toBeGreaterThan(Date.parse(version))
    // a maintenance write on an outdated version is a conflict like any other
    const stale = await call('admin', 'PATCH', `${documents(maintained)}/${id}/partial`, { text: 'late', metaData: { updated: version, updatedBy: 'script:convert' } }, alice.user, true)
    expect(stale.status).toBe(409)
  })

  it('keeps the sent change fields of a replace, stamps the missing ones (2.8.0)', async () => {
    const id = await insertAs(alice.user, maintained, { text: 'replace-me' })
    const changedBy = 'script:replace'
    const response = await call('admin', 'PATCH', `${documents(maintained)}/${id}`, { text: 'replaced', metaData: { updatedBy: changedBy } }, undefined, true)
    expect(response.status).toBe(200)
    const after = (await stored(maintained, id))!.metaData as Record<string, unknown>
    expect([after.updatedBy, after.createdBy]).toEqual([changedBy, alice.user])
  })

  it('ignores the header for every other caller, and without preserveOnUpdate (2.8.0)', async () => {
    const id = await insertAs(alice.user, maintained, { text: 'guarded' })
    expect((await call('carol', 'PATCH', `${documents(maintained)}/${id}/partial`, { text: 'carol', metaData: { updatedBy: 'script:x' } }, undefined, true)).status).toBe(200)
    expect(((await stored(maintained, id))!.metaData as Record<string, unknown>).updatedBy).toBe(carol.user)
    // an administrator without the header: stamped as usual
    expect((await call('admin', 'PATCH', `${documents(maintained)}/${id}/partial`, { text: 'admin', metaData: { updatedBy: 'script:x' } }, alice.user)).status).toBe(200)
    expect(((await stored(maintained, id))!.metaData as Record<string, unknown>).updatedBy).toBe(alice.user)
    // a collection without preserveOnUpdate
    const plain = await insertAs(alice.user, stamped, { text: 'plain' })
    expect((await call('admin', 'PATCH', `${documents(stamped)}/${plain}/partial`, { text: 'x', metaData: { updatedBy: 'script:x' } }, alice.user, true)).status).toBe(200)
    expect(((await stored(stamped, plain))!.metaData as Record<string, unknown>).updatedBy).toBe(alice.user)
  })

  it('keeps the sent change fields in server code with the option keepTimestamps (2.8.0)', async () => {
    const id = await insertAs(alice.user, maintained, { text: 'server-code' })
    const before = (await stored(maintained, id))!.metaData as Record<string, unknown>
    const keeping = server.core.collection(maintained, { user: 'system', keepTimestamps: true })
    expect((await keeping.update(id, { text: 'kept', metaData: { updated: before.updated, updatedBy: 'job:nightly' } })).modifiedCount).toBe(1)
    expect((await stored(maintained, id))!.metaData).toMatchObject({ updated: before.updated, updatedBy: 'job:nightly' })
    // without the option the system user stamps as usual
    await server.core.collection(maintained, { user: 'system' }).update(id, { text: 'stamped', metaData: { updatedBy: 'job:nightly' } })
    expect(((await stored(maintained, id))!.metaData as Record<string, unknown>).updatedBy).toBe('system')
  })

  it('copies a declared collection without its own indexes to an undeclared target (2.8.0)', async () => {
    await insertAs(alice.user, owned, { text: 'to copy' })
    const ownIndexes = await withDatabase(async db => (await db.collection(owned).listIndexes().toArray()).map(index => String(index.name)).filter(name => name.startsWith('mongocamp_idx_')))
    expect(ownIndexes.length).toBeGreaterThan(0)
    const target = `${owned}_copy`
    try {
      const response = await call('admin', 'POST', `/mongodb/collections/${owned}/copy`, { target })
      expect(response.status).toBe(200)
      const answer = JSON.parse(await response.text()) as { indexes: number, skippedIndexes: number }
      expect(answer.skippedIndexes).toBe(ownIndexes.length)
      const copied = await withDatabase(async db => (await db.collection(target).listIndexes().toArray()).map(index => String(index.name)))
      expect(copied.filter(name => name.startsWith('mongocamp_idx_'))).toEqual([])
    }
    finally {
      await withDatabase(db => db.collection(target).drop().catch(() => false))
    }
  })

  it('refuses a preserveOnInsert that is no boolean', () => {
    expect(() => defineMongocampCollection({ name: 'y', schema: z.looseObject({}), owner: { preserveOnInsert: 'yes' as unknown as boolean } })).toThrow(/preserveOnInsert/)
    expect(() => defineMongocampCollection({ name: 'x', schema: z.looseObject({}), timestamps: { preserveOnInsert: 'yes' as unknown as boolean } })).toThrow(/preserveOnInsert/)
  })
})
