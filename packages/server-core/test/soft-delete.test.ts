import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { resolveBehaviours } from '../src/collections/behaviours'
import { CollectionRegistry, declare, defineMongocampCollection } from '../src/collections/declarations'
import { notDeleted, registerSoftDelete, restoreUpdate } from '../src/collections/soft-delete'
import type { MongocampContext } from '../src/context'
import type { ReadOperation } from '../src/events/interceptors'
import { WriteInterceptors } from '../src/events/interceptors'

// 2.3.0 (plan 04 phase 6): soft delete — the update of a delete, the scopes of reads, the restore update

const now = new Date('2026-03-03T00:00:00Z')
const user = { userId: 'dora', password: '', apiKey: null, roles: [] }

describe('soft delete', () => {
  it('builds the condition of not deleted documents and the restore update (with change fields of timestamps)', () => {
    expect(notDeleted({ field: 'removedAt' })).toEqual({ removedAt: { $exists: false } })
    expect(restoreUpdate(resolveBehaviours({ softDelete: true }), { now, userId: 'dora' })).toEqual({ $unset: { deletedAt: '' } })
    expect(restoreUpdate(resolveBehaviours({ softDelete: true, timestamps: { updatedBy: true } }), { now, userId: 'dora' }))
      .toEqual({ $unset: { deletedAt: '' }, $set: { updatedAt: now, updatedBy: 'dora' } })
  })

  it('turns a delete into the mark and scopes reads by operation and withDeleted', async () => {
    const context = {
      database: { db: (name?: string) => ({ databaseName: name ?? 'main' }) },
      config: { string: () => 'mc_' },
      collections: new CollectionRegistry(),
      interceptors: new WriteInterceptors(),
    } as unknown as MongocampContext
    const orders = defineMongocampCollection({ name: 'orders', schema: z.object({ n: z.int() }), softDelete: true })
    context.collections.add(declare(context, [orders]))
    registerSoftDelete(context, new Set([orders]), () => now)
    const deleted = await context.interceptors.run('document:beforeDelete', { user, collectionName: 'orders', databaseName: 'main', filter: { n: 1 }, many: false })
    expect(deleted.instead).toEqual({ update: { $set: { deletedAt: now } } })
    const scopes = async (operation: ReadOperation, withDeleted = false) => (await context.interceptors.run('document:beforeRead', { user, collectionName: 'orders', databaseName: 'main', filter: {}, operation, scopes: [], withDeleted })).scopes
    expect(await scopes('list')).toEqual([{ deletedAt: { $exists: false } }])
    expect(await scopes('list', true)).toEqual([])
    // writes never reach deleted documents, also with withDeleted; a restore only reaches deleted ones
    expect(await scopes('write', true)).toEqual([{ deletedAt: { $exists: false } }])
    expect(await scopes('restore')).toEqual([{ deletedAt: { $exists: true } }])
    expect((await context.interceptors.run('document:beforeRead', { user, collectionName: 'other', databaseName: 'main', filter: {}, operation: 'list', scopes: [], withDeleted: false })).scopes).toEqual([])
  })
})
