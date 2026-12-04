import type { ObjectId } from 'mongodb'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { InferDocument, InferDocumentInput } from '../src'
import { defineMongocampCollection } from '../src'
import { validateDocument } from '../src/collections/declarations'
import type { DeclaredCollection } from '../src/collections/declarations'

// 3.0.0 (plan 12 phase 10): `_id` in the declared types without `_id: z.instanceof(ObjectId).optional()` in every schema

const orders = defineMongocampCollection({ name: 'orders', schema: z.strictObject({ customer: z.string() }), timestamps: true })
const slugs = defineMongocampCollection({ name: 'slugs', schema: z.object({ _id: z.string(), title: z.string() }) })

const declared = (definition: typeof orders | typeof slugs) => ({ definition, validation: 'error' }) as unknown as DeclaredCollection

describe('_id in declared types', () => {
  it('reads an ObjectId, inserts without one, a declared _id wins', () => {
    expectTypeOf<InferDocument<typeof orders>['_id']>().toEqualTypeOf<ObjectId>()
    expectTypeOf<InferDocumentInput<typeof orders>>().toEqualTypeOf<{ customer: string, _id?: ObjectId, createdAt?: Date, updatedAt?: Date }>()
    const input: InferDocumentInput<typeof orders> = { customer: 'a' }
    expect(input.customer).toBe('a')
    expectTypeOf<InferDocument<typeof slugs>>().toEqualTypeOf<{ _id: string, title: string }>()
  })

  it('validates _id only when the schema declares it', async () => {
    const { ObjectId } = await import('mongodb')
    const id = new ObjectId()
    expect(await validateDocument(declared(orders), { _id: id, customer: 'a' })).toEqual({ document: { _id: id, customer: 'a' } })
    expect((await validateDocument(declared(orders), { _id: id, customer: 1 })).issues).toEqual([{ path: 'customer', message: expect.any(String) }])
    expect(await validateDocument(declared(slugs), { _id: 'hello', title: 'Hello' })).toEqual({ document: { _id: 'hello', title: 'Hello' } })
    expect((await validateDocument(declared(slugs), { _id: 3, title: 'Hello' })).issues?.[0]?.path).toBe('_id')
  })
})
