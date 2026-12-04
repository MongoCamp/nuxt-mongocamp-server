import { ObjectId } from 'mongodb'
import * as v from 'valibot'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import { resolveBehaviours, systemFields } from '../src/collections/behaviours'
import type { InferDocument, InferDocumentInput } from '../src/collections/declarations'
import { defineMongocampCollection } from '../src/collections/declarations'

// 2.3.0 (plan 04 phase 1): the behaviour flags of a declaration, their defaults and the fields they add to the document types

const order = z.object({ _id: z.instanceof(ObjectId).optional(), customer: z.string(), qty: z.int() })

describe('behaviour flags', () => {
  it('resolve true to the defaults', () => {
    expect(resolveBehaviours({ timestamps: true, owner: true, softDelete: true, versioned: true, audit: true })).toEqual({
      timestamps: { createdAt: 'createdAt', updatedAt: 'updatedAt' },
      owner: { field: 'owner', read: 'own', adminBypass: true },
      softDelete: { field: 'deletedAt' },
      versioned: { mode: 'counter', field: '_v', required: false },
      audit: { retentionDays: 365 },
      protectedFields: [],
    })
    expect(resolveBehaviours({})).toEqual({ protectedFields: [] })
    expect(resolveBehaviours({ timestamps: false, owner: false })).toEqual({ protectedFields: [] })
  })

  it('take nested paths and who-fields; the owner is the creator then, the version may be the update time', () => {
    const resolved = resolveBehaviours({
      timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy', updatedBy: 'metaData.updatedBy' },
      owner: { read: 'all' },
      versioned: { mode: 'timestamp', required: true },
      softDelete: { purgeAfterDays: 30 },
      protectedFields: ['public', 'settings.flags'],
    })
    expect(resolved.owner).toEqual({ field: 'metaData.createdBy', read: 'all', adminBypass: true })
    expect(resolved.versioned).toEqual({ mode: 'timestamp', field: 'metaData.updated', required: true })
    expect(resolved.softDelete).toEqual({ field: 'deletedAt', purgeAfterDays: 30 })
    expect(systemFields(resolved).map(entry => entry.path)).toEqual(['metaData.created', 'metaData.updated', 'metaData.createdBy', 'metaData.updatedBy', 'deletedAt'])
    expect(resolveBehaviours({ timestamps: { createdBy: true } }).timestamps).toEqual({ createdAt: 'createdAt', updatedAt: 'updatedAt', createdBy: 'createdBy' })
  })

  it.each([
    [{ timestamps: { created: 'x' } }, 'timestamps has unknown options created'],
    [{ owner: 'yes' }, 'owner must be true, false or an options object'],
    [{ owner: { read: 'mine' } }, 'owner.read must be \'own\', \'all\' or a function'],
    [{ softDelete: { field: 'a..b' } }, 'without empty parts'],
    [{ softDelete: { field: '$deleted' } }, 'without empty parts or "$"'],
    [{ owner: { field: '_id.user' } }, 'cannot be _id'],
    [{ softDelete: { purgeAfterDays: 0 } }, 'softDelete.purgeAfterDays must be a positive number'],
    [{ versioned: { mode: 'timestamp' } }, 'set timestamps too'],
    [{ timestamps: true, versioned: { mode: 'timestamp', field: 'v' } }, 'versioned.field is for mode \'counter\''],
    [{ timestamps: true, softDelete: { field: 'updatedAt' } }, 'timestamps.updatedAt (updatedAt) and softDelete.field (updatedAt) write the same field'],
    [{ timestamps: { createdAt: 'meta' }, owner: { field: 'meta.user' } }, 'write the same field'],
    [{ timestamps: true, protectedFields: ['createdAt'] }, 'fields of behaviours are protected anyway'],
  ])('refuse %o', (flags, message) => {
    expect(() => resolveBehaviours(flags as never)).toThrow(message)
  })

  it('refuse a schema field that a behaviour writes, naming the collection and the source', () => {
    expect(() => defineMongocampCollection({ name: 'orders', schema: order.extend({ createdAt: z.date() }), timestamps: true, source: 'orders.ts' }))
      .toThrow('the declared collection orders: the schema declares createdAt, which timestamps.createdAt writes: remove it from the schema, the document type gets it from the behaviour (orders.ts)')
    expect(() => defineMongocampCollection({ name: 'orders', schema: order.extend({ metaData: z.object({ created: z.date() }) }), timestamps: { createdAt: 'metaData.created' } }))
      .toThrow('the schema declares metaData.created')
    // an object of the schema that a behaviour writes into exists on every document: its fields must be optional
    expect(() => defineMongocampCollection({ name: 'orders', schema: order.extend({ metaData: z.object({ tags: z.array(z.string()) }).optional() }), timestamps: { createdAt: 'metaData.created' } }))
      .toThrow('the schema object metaData has required fields (tags), but timestamps.createdAt writes metaData.created into it')
    expect(() => defineMongocampCollection({ name: 'orders', schema: order.extend({ metaData: z.object({ tags: z.array(z.string()).optional() }) }), timestamps: { createdAt: 'metaData.created' } })).not.toThrow()
    // schemas without JSON Schema export are not checked
    expect(() => defineMongocampCollection({ name: 'orders', schema: v.object({ createdAt: v.date() }), timestamps: true })).not.toThrow()
  })
})

describe('types with behaviours', () => {
  it('add the system fields with their defaults', () => {
    const _orders = defineMongocampCollection({ name: 'orders', schema: order, timestamps: true, owner: true, softDelete: true, versioned: true, audit: true })
    expectTypeOf<InferDocument<typeof _orders>>().toEqualTypeOf<{
      _id?: ObjectId | undefined
      customer: string
      qty: number
      createdAt: Date
      updatedAt: Date
      owner: string
      deletedAt?: Date
      _v: number
    }>()
    expectTypeOf<InferDocumentInput<typeof _orders>>().toEqualTypeOf<{
      _id?: ObjectId | undefined
      customer: string
      qty: number
      createdAt?: Date
      updatedAt?: Date
      owner?: string
      deletedAt?: Date
      _v?: number
    }>()
  })

  it('build nested objects for dot paths; the owner is the creator, the version the update time', () => {
    const _notes = defineMongocampCollection({
      name: 'notes',
      schema: z.object({ text: z.string(), metaData: z.object({ tags: z.array(z.string()).optional() }) }),
      timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy', updatedBy: 'metaData.updatedBy' },
      owner: { read: 'all' },
      versioned: { mode: 'timestamp' },
    })
    expectTypeOf<InferDocument<typeof _notes>>().toEqualTypeOf<{
      text: string
      _id: ObjectId
      metaData: { tags?: string[] | undefined, created: Date, updated: Date, createdBy: string, updatedBy: string }
    }>()
  })

  it('rename fields and add who-fields with true', () => {
    const _items = defineMongocampCollection({ name: 'items', schema: z.object({ n: z.int() }), timestamps: { createdBy: true }, softDelete: { field: 'removedAt' }, versioned: { field: 'rev' } })
    expectTypeOf<InferDocument<typeof _items>>().toEqualTypeOf<{ n: number, _id: ObjectId, createdAt: Date, updatedAt: Date, createdBy: string, removedAt?: Date, rev: number }>()
  })

  it('leave the types alone without behaviours or with audit and protected fields only', () => {
    const _plain = defineMongocampCollection({ name: 'plain', schema: order, audit: true, protectedFields: ['qty'], timestamps: false })
    expectTypeOf<InferDocument<typeof _plain>>().toEqualTypeOf<{ _id?: ObjectId | undefined, customer: string, qty: number }>()
  })
})
