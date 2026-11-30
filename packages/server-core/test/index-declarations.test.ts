import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { resolveBehaviours } from '../src/collections/behaviours'
import { defineMongocampCollection } from '../src/collections/declarations'
import { resolveIndexes } from '../src/collections/indexes'

// 2.4.0 (plan 05 phase 1): indexes in the declaration, the indexes of the behaviours

const none = resolveBehaviours({})

describe('index declarations', () => {
  it('resolve every form to key, options and an own name', () => {
    const indexes = resolveIndexes([
      'status',
      '-createdAt',
      ['customerId', '-createdAt'],
      { fields: { number: 1 }, unique: true },
      { fields: { text: 'text' } },
      { fields: { expiresAt: 1 }, expireAfterSeconds: 0 },
      { fields: { 'address.zip': 1 }, sparse: true, name: 'zip' },
    ], none)
    expect(indexes.map(index => [index.name, index.key, index.options])).toEqual([
      ['mongocamp_idx_status_1', { status: 1 }, {}],
      ['mongocamp_idx_createdAt_-1', { createdAt: -1 }, {}],
      ['mongocamp_idx_customerId_1_createdAt_-1', { customerId: 1, createdAt: -1 }, {}],
      ['mongocamp_idx_number_1', { number: 1 }, { unique: true }],
      ['mongocamp_idx_text_text', { text: 'text' }, {}],
      ['mongocamp_idx_expiresAt_1', { expiresAt: 1 }, { expireAfterSeconds: 0 }],
      ['mongocamp_idx_zip', { 'address.zip': 1 }, { sparse: true }],
    ])
    expect(new Set(indexes.map(index => index.fingerprint)).size).toBe(7)
    expect(resolveIndexes(['status'], none)[0]!.fingerprint).toBe(indexes[0]!.fingerprint)
    expect(resolveIndexes([{ fields: { status: 1 }, unique: true }], none)[0]!.fingerprint).not.toBe(indexes[0]!.fingerprint)
  })

  it('add an index on the owner field, unless one starts with it', () => {
    expect(resolveIndexes([], resolveBehaviours({ owner: true })).map(index => [index.name, index.origin])).toEqual([['mongocamp_idx_owner_1', 'owner']])
    expect(resolveIndexes([['owner', '-createdAt']], resolveBehaviours({ owner: true })).map(index => index.origin)).toEqual(['declaration'])
    expect(resolveIndexes([], resolveBehaviours({ owner: true, timestamps: { createdBy: 'meta.by' } }))[0]!.key).toEqual({ 'meta.by': 1 })
  })

  it('make unique indexes partial on documents that are not deleted, keeping an own partial filter', () => {
    const softDelete = resolveBehaviours({ softDelete: true })
    expect(resolveIndexes([{ fields: { number: 1 }, unique: true }], softDelete)[0]!.options).toEqual({ unique: true, partialFilterExpression: { deletedAt: null } })
    expect(resolveIndexes([{ fields: { number: 1 }, unique: true, partialFilterExpression: { number: { $type: 'string' } } }], softDelete)[0]!.options.partialFilterExpression).toEqual({ number: { $type: 'string' } })
    expect(resolveIndexes(['status'], softDelete)[0]!.options).toEqual({})
    // 2.6.0: the declaration answer tells which partial filter soft delete added
    expect(resolveIndexes([{ fields: { number: 1 }, unique: true }], softDelete)[0]!.softDeleteFilter).toBe(true)
    expect(resolveIndexes([{ fields: { number: 1 }, unique: true, partialFilterExpression: { number: { $type: 'string' } } }], softDelete)[0]!.softDeleteFilter).toBeUndefined()
  })

  it.each([
    [[[]], 'indexes[0] has no fields'],
    [[{ fields: {} }], 'indexes[0] has no fields'],
    [['$where'], 'without empty parts or "$"'],
    [[{ fields: { a: 2 } }], 'the direction of a must be 1, -1 or \'text\''],
    [[{ fields: { a: 1 }, uniq: true }], 'unknown options uniq'],
    [[{ fields: { a: 1, b: 1 }, expireAfterSeconds: 10 }], 'exactly one field'],
    [[{ fields: { a: 'text' } }, { fields: { b: 'text' } }], 'at most one text index'],
    [['a', { fields: { a: 1 } }], 'two indexes are named mongocamp_idx_a_1'],
  ])('refuse %j', (declarations, message) => {
    expect(() => resolveIndexes(declarations as never, none)).toThrow(message)
  })

  it('are checked when a collection is declared, the error names the collection', () => {
    expect(() => defineMongocampCollection({ name: 'orders', schema: z.object({}), indexes: [{ fields: {} }], source: 'orders.ts' }))
      .toThrow('the declared collection orders: indexes[0] has no fields (orders.ts)')
  })
})
