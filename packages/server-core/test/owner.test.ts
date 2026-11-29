import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { MongocampCollectionDefinition } from '../src/collections/declarations'
import { CollectionRegistry, declare, defineMongocampCollection } from '../src/collections/declarations'
import { registerOwner } from '../src/collections/owner'
import type { MongocampContext } from '../src/context'
import type { ReadOperation } from '../src/events/interceptors'
import { WriteInterceptors } from '../src/events/interceptors'

// 2.3.0 (plan 04 phase 7): owner access — the owner is written on insert, reads and writes are scoped to it

const user = { userId: 'ann', password: '', apiKey: null, roles: [] }

function setup(definition: MongocampCollectionDefinition) {
  const context = {
    database: { db: (name?: string) => ({ databaseName: name ?? 'main' }) },
    config: { string: () => 'mc_' },
    collections: new CollectionRegistry(),
    interceptors: new WriteInterceptors(),
  } as unknown as MongocampContext
  context.collections.add(declare(context, [definition]))
  registerOwner(context, new Set([definition]))
  const scopes = async (operation: ReadOperation, isAdmin = false) => (await context.interceptors.run('document:beforeRead', { user, isAdmin, collectionName: definition.name, databaseName: 'main', filter: {}, operation, scopes: [], withDeleted: false })).scopes
  return { context, scopes }
}
const schema = z.object({ text: z.string() })

describe('owner', () => {
  it('scopes reads and writes to the owner with read own (default), not for administrators', async () => {
    const { scopes } = setup(defineMongocampCollection({ name: 'notes', schema, owner: true }))
    expect(await scopes('list')).toEqual([{ owner: 'ann' }])
    expect(await scopes('write')).toEqual([{ owner: 'ann' }])
    expect(await scopes('restore')).toEqual([{ owner: 'ann' }])
    expect(await scopes('list', true)).toEqual([])
    expect(await scopes('write', true)).toEqual([])
  })

  it('lets everybody read with read all, writes stay with the owner; admin bypass can be switched off', async () => {
    const { scopes } = setup(defineMongocampCollection({ name: 'notes', schema, owner: { read: 'all', adminBypass: false } }))
    expect(await scopes('list')).toEqual([])
    expect(await scopes('write')).toEqual([{ owner: 'ann' }])
    expect(await scopes('write', true)).toEqual([{ owner: 'ann' }])
  })

  it('reads with the scope of a function of the application', async () => {
    const { scopes } = setup(defineMongocampCollection({ name: 'notes', schema, owner: { read: ({ user: reader }) => ({ $or: [{ owner: reader.userId }, { sharedWith: reader.userId }] }) } }))
    expect(await scopes('search')).toEqual([{ $or: [{ owner: 'ann' }, { sharedWith: 'ann' }] }])
    expect(await scopes('write')).toEqual([{ owner: 'ann' }])
  })

  it('writes the owner of new documents, or leaves it to timestamps.createdBy', async () => {
    const own = setup(defineMongocampCollection({ name: 'notes', schema, owner: true }))
    const inserted = await own.context.interceptors.run('document:beforeInsert', { user, collectionName: 'notes', databaseName: 'main', documents: [{ text: 'a' }], source: 'insert' })
    expect(inserted.documents).toEqual([{ text: 'a', owner: 'ann' }])
    const creator = setup(defineMongocampCollection({ name: 'notes', schema, owner: true, timestamps: { createdBy: 'meta.by' } }))
    const byTimestamps = await creator.context.interceptors.run('document:beforeInsert', { user, collectionName: 'notes', databaseName: 'main', documents: [{ text: 'a' }], source: 'insert' })
    expect(byTimestamps.documents).toEqual([{ text: 'a' }])
    expect(await creator.scopes('list')).toEqual([{ 'meta.by': 'ann' }])
  })
})
