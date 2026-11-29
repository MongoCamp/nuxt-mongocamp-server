import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { resolveBehaviours } from '../src/collections/behaviours'
import { CollectionRegistry, declare, defineMongocampCollection } from '../src/collections/declarations'
import { stampInsert, stampReplace, stampUpdate, registerTimestamps } from '../src/collections/timestamps'
import type { MongocampContext } from '../src/context'
import { WriteInterceptors } from '../src/events/interceptors'

// 2.3.0 (plan 04 phase 3): the server writes creation and change time (and who) on every write path

const flat = resolveBehaviours({ timestamps: true }).timestamps!
const nested = resolveBehaviours({ timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy', updatedBy: 'metaData.updatedBy' } }).timestamps!
const then = new Date('2026-01-01T00:00:00Z')
const now = new Date('2026-02-02T00:00:00Z')
const stamp = { now, userId: 'bob' }

describe('timestamps', () => {
  it('set creation and change fields of a new document, flat by default and nested with who-fields', () => {
    const document: Record<string, unknown> = { text: 'a' }
    stampInsert(document, flat, stamp)
    expect(document).toEqual({ text: 'a', createdAt: now, updatedAt: now })
    const other: Record<string, unknown> = { text: 'a', metaData: { tags: [] } }
    stampInsert(other, nested, stamp)
    expect(other).toEqual({ text: 'a', metaData: { tags: [], created: now, updated: now, createdBy: 'bob', updatedBy: 'bob' } })
  })

  it('keep the creation fields of a replaced document and set the change fields', () => {
    const document: Record<string, unknown> = { text: 'b', metaData: { created: then, createdBy: 'alice' } }
    stampReplace(document, nested, stamp)
    expect(document).toEqual({ text: 'b', metaData: { created: then, createdBy: 'alice', updated: now, updatedBy: 'bob' } })
    // stored before the behaviour: the creation fields of this write
    const old: Record<string, unknown> = { text: 'c' }
    stampReplace(old, nested, stamp)
    expect(old).toEqual({ text: 'c', metaData: { created: now, createdBy: 'bob', updated: now, updatedBy: 'bob' } })
  })

  it('set the change fields of an update with dot paths', () => {
    expect(stampUpdate({ $set: { text: 'd' }, $unset: { note: '' } }, nested, stamp)).toEqual({ $set: { 'text': 'd', 'metaData.updated': now, 'metaData.updatedBy': 'bob' }, $unset: { note: '' } })
    expect(stampUpdate({ $set: {} }, flat, stamp)).toEqual({ $set: { updatedAt: now } })
  })

  it('are written by the interceptors of the declared collections with one time per request', async () => {
    const context = {
      database: { db: (name?: string) => ({ databaseName: name ?? 'main' }) },
      config: { string: () => 'mc_' },
      collections: new CollectionRegistry(),
      interceptors: new WriteInterceptors(),
    } as unknown as MongocampContext
    const notes = defineMongocampCollection({ name: 'notes', schema: z.object({ text: z.string() }), timestamps: { createdBy: true } })
    const plain = defineMongocampCollection({ name: 'plain', schema: z.object({ text: z.string() }) })
    context.collections.add(declare(context, [notes, plain]))
    let tick = 0
    registerTimestamps(context, new Set([notes, plain]), () => new Date(now.getTime() + tick++))
    const user = { userId: 'carol', password: '', apiKey: null, roles: [] }
    const inserted = await context.interceptors.run('document:beforeInsert', { user, collectionName: 'notes', databaseName: 'main', documents: [{ text: 'a' }, { text: 'b' }], source: 'insertMany' })
    expect(inserted.documents[0]!.createdAt).toEqual(inserted.documents[1]!.createdAt)
    expect(inserted.documents[1]).toMatchObject({ createdBy: 'carol' })
    const untouched = await context.interceptors.run('document:beforeInsert', { user, collectionName: 'plain', databaseName: 'main', documents: [{ text: 'a' }], source: 'insert' })
    expect(untouched.documents).toEqual([{ text: 'a' }])
  })
})
