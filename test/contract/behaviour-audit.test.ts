import { randomBytes } from 'node:crypto'
import type { Document } from 'mongodb'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.4.0 (plan 04 phase 9): every write to an audited collection leaves a record with before and after values, user and time

describe.runIf(isInProcess())('behaviour audit', () => {
  const suffix = randomBytes(3).toString('hex')
  const audited = `audited_orders_${suffix}`
  const hardDeleted = `audited_hard_${suffix}`
  const plain = `audited_plain_${suffix}`
  let server: ExtraServer
  let token: string
  let auditName: string

  const call = (method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`
  /** The records of a collection once `count` of them are written (they are written after the answer). */
  const records = async (collection: string, count: number, filter: Document = {}): Promise<Document[]> => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const found = await withDatabase(db => db.collection(auditName).find({ collection, ...filter }).sort({ at: 1, _id: 1 }).toArray())
      if (found.length >= count) {
        return found
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error(`fewer than ${count} audit records for ${collection}`)
  }

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    const schema = z.object({ _id: z.instanceof(ObjectId).optional(), text: z.string(), n: z.int().optional() })
    await server.core.use(collections([
      defineMongocampCollection({ name: audited, schema, audit: { retentionDays: 30 }, softDelete: true }),
      defineMongocampCollection({ name: hardDeleted, schema, audit: true }),
    ]))
    auditName = server.core.context.database.internalCollectionName('audit')
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [audited, hardDeleted, plain]) {
        await db.collection(name).drop().catch(() => false)
      }
      await db.collection(auditName).deleteMany({ collection: { $in: [audited, hardDeleted, plain] } })
    })
    await server?.close()
  })

  it('records the life of a document: insert, update, replace, soft delete and restore, with before and after', async () => {
    const id = (await (await call('PUT', documents(audited), { text: 'v1' })).json()).insertedIds[0] as string
    await records(audited, 1)
    await call('PATCH', `${documents(audited)}/${id}/partial`, { text: 'v2' })
    await records(audited, 2)
    await call('PATCH', `${documents(audited)}/${id}`, { text: 'v3' })
    await records(audited, 3)
    await call('DELETE', `${documents(audited)}/${id}`)
    await records(audited, 4)
    await call('POST', `${documents(audited)}/${id}/restore`)
    const history = await records(audited, 5, { documentId: new ObjectId(id) })
    expect(history.map(record => [record.operation, record.before?.text, record.after?.text])).toEqual([
      ['insert', undefined, 'v1'],
      ['update', 'v1', 'v2'],
      ['replace', 'v2', 'v3'],
      ['softDelete', 'v3', 'v3'],
      ['restore', 'v3', 'v3'],
    ])
    expect(history[3]!.after.deletedAt).toBeInstanceOf(Date)
    expect(history[4]!.after).not.toHaveProperty('deletedAt')
    expect(history.every(record => record.user === adminCredentials.user && record.database === server.core.context.database.db().databaseName)).toBe(true)
    // kept for the retention of the declaration
    expect(history[0]!.expiresAt.getTime() - history[0]!.at.getTime()).toBe(30 * 86_400_000)
  })

  it('records many writes per document and a hard delete without after', async () => {
    await call('PUT', `${documents(hardDeleted)}/many/insert`, [{ text: 'm1', n: 1 }, { text: 'm2', n: 1 }])
    await records(hardDeleted, 2)
    await call('PATCH', `${documents(hardDeleted)}/many/update`, { filter: { n: 1 }, document: { text: 'mm' } })
    const updates = await records(hardDeleted, 2, { operation: 'update' })
    expect(updates.map(record => record.after.text)).toEqual(['mm', 'mm'])
    await call('DELETE', `${documents(hardDeleted)}/many/delete`, { n: 1 })
    const deletes = await records(hardDeleted, 2, { operation: 'delete' })
    expect(deletes.every(record => record.before.text === 'mm' && record.after === undefined)).toBe(true)
  })

  it('records nothing for collections without the flag', async () => {
    await call('PUT', documents(plain), { text: 'p' })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(await withDatabase(db => db.collection(auditName).countDocuments({ collection: plain }))).toBe(0)
  })

  it('keeps the indexes of the records (history, retention)', async () => {
    const indexes = await withDatabase(db => db.collection(auditName).indexes())
    expect(indexes.find(index => index.name === 'mongocamp_audit_retention')).toMatchObject({ key: { expiresAt: 1 }, expireAfterSeconds: 0 })
    expect(indexes.some(index => index.name === 'mongocamp_audit_history')).toBe(true)
  })
})
