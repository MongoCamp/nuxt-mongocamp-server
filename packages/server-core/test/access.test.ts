import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AccessRules } from '../src/collections/access'
import { describeAccess, evaluateRule, registerAccess, resolveAccess } from '../src/collections/access'
import type { MongocampCollectionDefinition } from '../src/collections/declarations'
import { CollectionRegistry, declare, defineMongocampCollection } from '../src/collections/declarations'
import { declarationInfo } from '../src/collections/declaration-info'
import type { MongocampContext } from '../src/context'
import type { ReadOperation } from '../src/events/interceptors'
import { WriteInterceptors } from '../src/events/interceptors'
import { registerOwner } from '../src/collections/owner'

// 2.10.0 (plan 10 phases 1-3): access rules of declared collections, resolved at the declaration and enforced by interceptors

const ann = { userId: 'ann', password: '', apiKey: null, roles: ['editor'] }
const bob = { userId: 'bob', password: '', apiKey: null, roles: [] }
const schema = z.object({ text: z.string() })

function setup(access: AccessRules) {
  const definition: MongocampCollectionDefinition = defineMongocampCollection({ name: 'notes', schema, access })
  const context = {
    database: { db: (name?: string) => ({ databaseName: name ?? 'main' }) },
    config: { string: () => 'mc_' },
    collections: new CollectionRegistry(),
    interceptors: new WriteInterceptors(),
  } as unknown as MongocampContext
  const declared = declare(context, [definition])
  context.collections.add(declared)
  registerAccess(context, new Set([definition]))
  const base = { collectionName: 'notes', databaseName: 'main' }
  return {
    declared: declared[0]!,
    scopes: async (user: typeof ann, operation: ReadOperation, isAdmin = false) => (await context.interceptors.run('document:beforeRead', { ...base, user, isAdmin, filter: {}, operation, scopes: [], withDeleted: false })).scopes,
    insert: (user: typeof ann, documents: Array<Record<string, unknown>>) => context.interceptors.run('document:beforeInsert', { ...base, user, isAdmin: false, documents, source: documents.length > 1 ? 'insertMany' : 'insert' }),
    update: async (user: typeof ann) => (await context.interceptors.run('document:beforeUpdate', { ...base, user, isAdmin: false, filter: { _id: 1 }, update: { $set: { text: 'x' } }, many: false })).filter,
    remove: async (user: typeof ann) => (await context.interceptors.run('document:beforeDelete', { ...base, user, isAdmin: false, filter: { _id: 1 }, many: false })).filter,
  }
}

describe('access rules', () => {
  it('resolves shorthands, keeps a missing rule open and refuses unknown keys and wrong values', () => {
    expect(resolveAccess(undefined)).toBeUndefined()
    const resolved = resolveAccess({ read: true, create: ['editor'], delete: false })!
    expect(resolved.adminBypass).toBe(true)
    expect(describeAccess(resolved)).toEqual({
      read: { kind: 'all' },
      create: { kind: 'roles', roles: ['editor'] },
      update: { kind: 'all' },
      delete: { kind: 'none' },
      adminBypass: true,
    })
    expect(describeAccess(resolveAccess({ read: () => true, adminBypass: false })!)).toMatchObject({ read: { kind: 'custom' }, adminBypass: false })
    expect(() => defineMongocampCollection({ name: 'n', schema, access: { write: true } as AccessRules })).toThrow(/the declared collection n: access has unknown keys write/)
    expect(() => defineMongocampCollection({ name: 'n', schema, access: { read: 'all' as unknown as boolean } })).toThrow(/access.read must be/)
    expect(() => defineMongocampCollection({ name: 'n', schema, access: { read: [''] } })).toThrow(/access.read must be/)
    expect(() => defineMongocampCollection({ name: 'n', schema, access: { adminBypass: 'no' as unknown as boolean } })).toThrow(/adminBypass/)
  })

  it('shows the rules in the declaration answer, and nothing without rules', () => {
    expect(declarationInfo(setup({ read: ['hr'] }).declared).access).toMatchObject({ read: { kind: 'roles', roles: ['hr'] }, create: { kind: 'all' } })
    const context = { database: { db: () => ({ databaseName: 'main' }) }, config: { string: () => 'mc_' } } as unknown as MongocampContext
    expect(declarationInfo(declare(context, [defineMongocampCollection({ name: 'plain', schema })])[0]!).access).toBeUndefined()
  })

  it('evaluates roles, booleans and functions; create must answer a boolean', async () => {
    const context = { user: ann, isAdmin: false, collectionName: 'notes', operation: 'read' as const }
    expect(await evaluateRule(['editor'], context)).toEqual({ allowed: true })
    expect(await evaluateRule(['hr'], context)).toEqual({ allowed: false })
    expect(await evaluateRule(async ({ user }) => ({ author: user.userId }), context)).toEqual({ allowed: true, scope: { author: 'ann' } })
    await expect(evaluateRule(() => ({ a: 1 }), { ...context, operation: 'create' })).rejects.toThrow(/must answer a boolean/)
    await expect(evaluateRule(() => 'yes' as unknown as boolean, context)).rejects.toThrow(/neither a boolean nor a filter/)
  })

  it('narrows reads by a filter, refuses a role rule with 403 and lets administrators through', async () => {
    const { scopes } = setup({ read: ({ user }) => ({ author: user.userId }) })
    expect(await scopes(ann, 'list')).toEqual([{ author: 'ann' }])
    expect(await scopes(ann, 'expand')).toEqual([{ author: 'ann' }])
    expect(await scopes(ann, 'list', true)).toEqual([])
    // the target of a write is checked by the write rules, not by read
    expect(await scopes(ann, 'write')).toEqual([])
    const roles = setup({ read: ['editor'] })
    expect(await roles.scopes(ann, 'get')).toEqual([])
    await expect(roles.scopes(bob, 'get')).rejects.toMatchObject({ status: 403 })
    // an expanded reference into a collection the user may not read becomes null instead of failing the read
    expect(await roles.scopes(bob, 'expand')).toEqual([{ _id: { $in: [] } }])
  })

  it('checks create per document, and update and delete on the target of the write', async () => {
    const { insert, update, remove, scopes } = setup({ create: ({ document }) => document?.text !== 'forbidden', update: ({ user }) => ({ author: user.userId }), delete: ['editor'] })
    await expect(insert(bob, [{ text: 'fine' }])).resolves.toBeDefined()
    await expect(insert(bob, [{ text: 'fine' }, { text: 'forbidden' }])).rejects.toMatchObject({ status: 403, message: expect.stringContaining('(document 1)') })
    expect(await update(bob)).toEqual({ $and: [{ _id: 1 }, { author: 'bob' }] })
    expect(await remove(ann)).toEqual({ _id: 1 })
    await expect(remove(bob)).rejects.toMatchObject({ status: 403 })
    // a restore of a soft-deleted document is an update
    expect(await scopes(bob, 'restore')).toEqual([{ author: 'bob' }])
  })

  it('applies to administrators when adminBypass is false', async () => {
    const { scopes } = setup({ read: false, adminBypass: false })
    await expect(scopes(ann, 'list', true)).rejects.toMatchObject({ status: 403 })
  })

  it('combines with owner: both scopes apply, owner.ts unchanged (plan 10 phase 6)', async () => {
    const definition: MongocampCollectionDefinition = defineMongocampCollection({ name: 'notes', schema, owner: { read: 'all' }, access: { read: ({ user }) => ({ team: user.roles[0] ?? 'none' }), delete: ['editor'] } })
    const context = {
      database: { db: (name?: string) => ({ databaseName: name ?? 'main' }) },
      config: { string: () => 'mc_' },
      collections: new CollectionRegistry(),
      interceptors: new WriteInterceptors(),
    } as unknown as MongocampContext
    context.collections.add(declare(context, [definition]))
    registerOwner(context, new Set([definition]))
    registerAccess(context, new Set([definition]))
    const base = { collectionName: 'notes', databaseName: 'main', isAdmin: false, filter: {}, withDeleted: false }
    expect((await context.interceptors.run('document:beforeRead', { ...base, scopes: [], user: ann, operation: 'list' })).scopes).toEqual([{ team: 'editor' }])
    // the target of a write: owner narrows it, the delete rule of access refuses bob
    expect((await context.interceptors.run('document:beforeRead', { ...base, scopes: [], user: bob, operation: 'write' })).scopes).toEqual([{ owner: 'bob' }])
    await expect(context.interceptors.run('document:beforeDelete', { collectionName: 'notes', databaseName: 'main', isAdmin: false, user: bob, filter: { owner: 'bob' }, many: false })).rejects.toMatchObject({ status: 403 })
    expect((await context.interceptors.run('document:beforeDelete', { collectionName: 'notes', databaseName: 'main', isAdmin: false, user: ann, filter: { owner: 'ann' }, many: false })).filter).toEqual({ owner: 'ann' })
  })
})
