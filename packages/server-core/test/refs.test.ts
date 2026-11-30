import { ObjectId } from 'mongodb'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { InferDocument } from '../src/collections/declarations'
import { defineMongocampCollection, refsOf } from '../src/collections/declarations'
import type { ExpandedDocument, InferRefs } from '../src/collections/refs'

// 2.4.0 (plan 05 phase 6): references in the declaration and the types of expanded documents

const customers = defineMongocampCollection({
  name: 'customers',
  schema: z.object({ _id: z.instanceof(ObjectId), name: z.string() }),
})

const orders = defineMongocampCollection({
  name: 'orders',
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    customerId: z.instanceof(ObjectId),
    tagIds: z.array(z.string()).optional(),
    billing: z.object({ accountId: z.string().nullable() }).optional(),
    lines: z.array(z.object({ productId: z.string() })).optional(),
  }),
  owner: true,
  refs: { 'customerId': 'customers', 'tagIds': { collection: 'tags' }, 'billing.accountId': 'crm:accounts' },
})

describe('refs', () => {
  it('resolve the targets, arrays from the schema', () => {
    expect(refsOf(orders)).toEqual([
      { field: 'customerId', collection: 'customers', many: false },
      { field: 'tagIds', collection: 'tags', many: true },
      { field: 'billing.accountId', collection: 'crm:accounts', many: false },
    ])
    expect(refsOf(customers)).toEqual([])
  })

  it('leave many open when the schema does not know the field', () => {
    const loose = { name: 'loose', schema: z.looseObject({}), refs: { customerId: 'customers' } }
    expect(refsOf(loose)).toEqual([{ field: 'customerId', collection: 'customers' }])
  })

  it('take many from the declaration when the schema does not tell, and refuse a contradiction (2.6.0)', () => {
    const loose = { name: 'loose', schema: z.looseObject({}), refs: { tagIds: { collection: 'tags', many: true }, customerId: { collection: 'customers', many: false } } }
    expect(refsOf(loose)).toEqual([{ field: 'tagIds', collection: 'tags', many: true }, { field: 'customerId', collection: 'customers', many: false }])
    expect(() => defineMongocampCollection({ name: 'orders', schema: orders.schema, refs: { tagIds: { collection: 'tags', many: false } } })).toThrow(/tagIds is declared with many: false, but the schema says an array/)
    expect(() => defineMongocampCollection({ name: 'orders', schema: orders.schema, refs: { customerId: { collection: 'customers', many: 'yes' as never } } })).toThrow(/many of customerId must be a boolean/)
  })

  it('refuse _id, fields of behaviours, paths through arrays and bad targets', () => {
    const base = { name: 'orders', schema: orders.schema }
    expect(() => defineMongocampCollection({ ...base, refs: { _id: 'customers' } })).toThrow(/declared collection orders: a field of refs cannot be _id/)
    expect(() => defineMongocampCollection({ ...base, owner: true, refs: { owner: 'users' } })).toThrow(/owner is written by owner/)
    expect(() => defineMongocampCollection({ ...base, refs: { 'lines.productId': 'products' } })).toThrow(/goes through an array/)
    expect(() => defineMongocampCollection({ ...base, refs: { customerId: '' } })).toThrow(/must be a collection name/)
    expect(() => defineMongocampCollection({ ...base, refs: { customerId: 'a:b:c' } })).toThrow(/must be a collection name/)
    expect(() => defineMongocampCollection({ ...base, refs: { customerId: { collection: 3 } as never } })).toThrow(/must be a collection name/)
  })

  it('type the expanded documents', () => {
    type Order = InferDocument<typeof orders>
    type Customer = InferDocument<typeof customers>
    type Refs = InferRefs<typeof orders>
    expectTypeOf<Refs>().toEqualTypeOf<{ 'customerId': 'customers', 'tagIds': 'tags', 'billing.accountId': 'crm:accounts' }>()
    expectTypeOf<InferRefs<typeof customers>>().toEqualTypeOf<Record<never, never>>()
    type Collections = { customers: Customer }

    type One = ExpandedDocument<Order, Refs, 'customerId', Collections>
    expectTypeOf<One['customerId']>().toEqualTypeOf<Customer | null>()
    expectTypeOf<One['tagIds']>().toEqualTypeOf<string[] | undefined>()

    // an array of ids becomes an array of documents; an undeclared target is a record
    type Both = ExpandedDocument<Order, Refs, 'customerId' | 'tagIds', Collections>
    expectTypeOf<Both['customerId']>().toEqualTypeOf<Customer | null>()
    expectTypeOf<Both['tagIds']>().toEqualTypeOf<Record<string, unknown>[] | undefined>()

    // a nested field
    type Nested = ExpandedDocument<Order, Refs, 'billing.accountId', Collections>
    expectTypeOf<NonNullable<Nested['billing']>['accountId']>().toEqualTypeOf<Record<string, unknown> | null>()
    expectTypeOf<Nested['customerId']>().toEqualTypeOf<ObjectId>()
  })
})
