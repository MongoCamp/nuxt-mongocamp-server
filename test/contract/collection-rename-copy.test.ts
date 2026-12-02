import { randomBytes } from 'node:crypto'
import type { Db } from 'mongodb'
import { beforeAll, describe, expect, it } from 'vitest'
import { bearer, isInProcess, loginToken, request, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/CollectionRenameSuite.scala` and `tests/CollectionCopySuite.scala`

const suffix = randomBytes(3).toString('hex')
const n = (name: string) => `${name}_${suffix}`

let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

const post = (path: string, body: unknown, token = adminToken) => request(path, {
  method: 'POST',
  headers: { ...bearer(token), 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
const rename = (collection: string, body: unknown, token = adminToken) => post(`/mongodb/collections/${collection}/rename`, body, token)
const copy = (collection: string, body: unknown, token = adminToken) => post(`/mongodb/collections/${collection}/copy`, body, token)

const exists = (name: string) => withDatabase(async db => (await db.listCollections({ name }).toArray()).length > 0)
const count = (name: string) => withDatabase(db => db.collection(name).countDocuments())
const indexNames = (name: string) => withDatabase(async db => new Set((await db.collection(name).listIndexes().toArray()).map(index => index.name as string)))
const temporaryCollections = () => withDatabase(async db => (await db.listCollections().toArray()).map(entry => entry.name).filter(name => name.startsWith('mc_copy_')))
const fill = (name: string, documents: number, marker: string) => withDatabase(async (db: Db) => {
  await db.collection(name).insertMany(Array.from({ length: documents }, (_, i) => ({ i: i + 1, marker })))
  await db.collection(name).createIndex({ i: 1 }, { name: `${name}_i` })
})

describe.runIf(isInProcess())('rename a collection', () => {
  it('renames a collection with its documents and indexes', async () => {
    await fill(n('renameSource'), 7, 'source')
    const response = await rename(n('renameSource'), { target: n('renameTarget') })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ name: n('renameTarget') })
    expect(await exists(n('renameSource'))).toBe(false)
    expect(await count(n('renameTarget'))).toBe(7)
    expect(await indexNames(n('renameTarget'))).toEqual(new Set(['_id_', `${n('renameSource')}_i`]))
  })

  it('answers an existing target with a conflict, dropTarget replaces it', async () => {
    await fill(n('renameA'), 3, 'a')
    await fill(n('renameB'), 5, 'b')
    const conflict = await rename(n('renameA'), { target: n('renameB') })
    expect(conflict.status).toBe(409)
    expect(conflict.headers.get('x-error-code')).toBe('4091')
    expect([await count(n('renameA')), await count(n('renameB'))]).toEqual([3, 5])
    expect((await rename(n('renameA'), { target: n('renameB'), dropTarget: true })).status).toBe(200)
    expect(await exists(n('renameA'))).toBe(false)
    expect(await count(n('renameB'))).toBe(3)
  })

  it('answers a collection that does not exist with 404', async () => {
    expect((await rename(n('renameMissing'), { target: n('renameWhatever') })).status).toBe(404)
    expect(await exists(n('renameWhatever'))).toBe(false)
  })

  it('refuses names that are not allowed with 400 / 4007', async () => {
    await fill(n('renameBad'), 1, 'x')
    for (const targetName of ['a$b', 'docs.files', 'system.views', 'mc_mine', 'other:target', n('renameBad'), ' ']) {
      const response = await rename(n('renameBad'), { target: targetName })
      expect(response.status, targetName).toBe(400)
      expect(response.headers.get('x-error-code'), targetName).toBe('4007')
    }
    expect(await exists(n('renameBad'))).toBe(true)
    for (const name of ['mc_users', 'sample-files.files', 'sample-files.chunks']) {
      expect((await rename(name, { target: 'stolen' })).status, name).toBe(400)
    }
  })

  it('needs the administrate grant for the collection and the write grant for the target', async () => {
    await fill('test', 2, 't')
    expect([401, 403]).toContain((await rename('test', { target: n('renamedByUser') }, userToken)).status)
    expect(await exists(n('renamedByUser'))).toBe(false)
    expect([401, 403]).toContain((await rename('accounts', { target: 'test' }, userToken)).status)
    expect(await exists('accounts')).toBe(true)
  })
})

describe.runIf(isInProcess())('copy a collection', () => {
  const source = n('copySource')

  beforeAll(async () => {
    await withDatabase(async (db) => {
      await db.collection(source).insertMany(Array.from({ length: 12 }, (_, index) => {
        const i = index + 1
        return { i, type: i <= 5 ? 'a' : 'b', title: `t${i}`, body: 'b' }
      }))
      await db.collection(source).createIndex({ type: 1, i: -1 }, { name: 'compound' })
      await db.collection(source).createIndex({ i: 1 }, { name: 'uniqueI', unique: true, partialFilterExpression: { i: { $gt: 0 } } })
      await db.collection(source).createIndex({ title: 'text', body: 'text' }, { name: 'texts', default_language: 'german' })
    })
  })

  it('copies a collection with its indexes, the source stays as it is', async () => {
    const response = await copy(source, { target: n('copyAll') })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ name: n('copyAll'), count: 12, indexes: 3, skippedIndexes: 0 })
    expect(await count(source)).toBe(12)
    expect(await indexNames(n('copyAll'))).toEqual(new Set(['_id_', 'compound', 'uniqueI', 'texts']))
    const unique = await withDatabase(async db => (await db.collection(n('copyAll')).listIndexes().toArray()).find(index => index.name === 'uniqueI'))
    expect(unique?.unique).toBe(true)
    expect(unique?.partialFilterExpression).toEqual({ i: { $gt: 0 } })
    expect(await temporaryCollections()).toEqual([])
  })

  it('copies only the documents of the filter, also none', async () => {
    const filtered = await copy(source, { target: n('copyFiltered'), filter: 'type:a' })
    expect((await filtered.json() as { count: number }).count).toBe(5)
    expect((await indexNames(n('copyFiltered'))).has('compound')).toBe(true)
    expect((await copy(source, { target: n('copyEmpty'), filter: 'type:nothing' })).status).toBe(200)
    expect(await count(n('copyEmpty'))).toBe(0)
    expect((await indexNames(n('copyEmpty'))).has('compound')).toBe(true)
  })

  it('copies without indexes, a conflict changes nothing, dropTarget replaces the target', async () => {
    expect((await copy(source, { target: n('copyPlain'), withIndexes: false })).status).toBe(200)
    expect(await indexNames(n('copyPlain'))).toEqual(new Set(['_id_']))
    const conflict = await copy(source, { target: n('copyPlain') })
    expect(conflict.status).toBe(409)
    expect(conflict.headers.get('x-error-code')).toBe('4091')
    expect((await copy(source, { target: n('copyPlain'), dropTarget: true, filter: 'type:b' })).status).toBe(200)
    expect(await count(n('copyPlain'))).toBe(7)
    expect(await indexNames(n('copyPlain'))).toEqual(new Set(['_id_', 'compound', 'uniqueI', 'texts']))
    expect(await temporaryCollections()).toEqual([])
  })

  it('refuses an invalid filter with 400 / 4001 and creates nothing', async () => {
    const response = await copy(source, { target: n('copyBad'), filter: 'type:(' })
    expect(response.status).toBe(400)
    expect(response.headers.get('x-error-code')).toBe('4001')
    expect(response.headers.get('x-error-message')).toBe('Invalid value for: filter')
    expect(await exists(n('copyBad'))).toBe(false)
  })

  it('leaves the target as it was and drops the temporary collection when the copy fails', async () => {
    await withDatabase(db => db.createCollection(n('copyViewTarget'), { viewOn: source, pipeline: [{ $limit: 1 }] }))
    try {
      expect((await copy(source, { target: n('copyViewTarget'), dropTarget: true })).status).not.toBe(200)
      expect(await exists(n('copyViewTarget'))).toBe(true)
      expect(await temporaryCollections()).toEqual([])
    }
    finally {
      await withDatabase(db => db.collection(n('copyViewTarget')).drop())
    }
  })

  it('refuses names that are not allowed and answers a missing source with 404', async () => {
    for (const targetName of ['a$b', 'docs.files', 'system.views', 'mc_mine', 'other:target', source]) {
      expect((await copy(source, { target: targetName })).status, targetName).toBe(400)
    }
    for (const name of ['mc_users', 'sample-files.files']) {
      expect((await copy(name, { target: 'stolen' })).status, name).toBe(400)
    }
    expect((await copy(n('copyMissing'), { target: n('copyOfMissing') })).status).toBe(404)
    expect(await exists(n('copyOfMissing'))).toBe(false)
    expect(await temporaryCollections()).toEqual([])
  })

  it('needs the read grant for the collection and the write grant for the target', async () => {
    expect([401, 403]).toContain((await copy('accounts', { target: n('copyOfAccounts') }, userToken)).status)
    expect([401, 403]).toContain((await copy('pokemon', { target: 'users' }, userToken)).status)
    expect((await copy('accounts', { target: 'users' }, userToken)).status).toBe(409)
  })
})
