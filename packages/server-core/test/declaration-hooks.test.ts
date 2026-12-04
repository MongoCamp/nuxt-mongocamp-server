import type { ObjectId } from 'mongodb'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import type { DeclarationHookContext } from '../src'
import { defineMongocampCollection } from '../src'

// 3.0.0 (plan 12 phase 14): the hooks of a declaration are typed by its schema (runtime: test/contract/declaration-hooks.test.ts)

describe('hooks in the declaration', () => {
  it('see the input of the schema, cast-free', () => {
    const orders = defineMongocampCollection({
      name: 'orders',
      schema: z.object({ customer: z.string(), qty: z.int().default(1) }),
      hooks: {
        beforeInsert(order, context) {
          expectTypeOf(order).toEqualTypeOf<{ customer: string, qty?: number | undefined, _id?: ObjectId }>()
          expectTypeOf(context).toExtend<DeclarationHookContext & { index: number }>()
          // @ts-expect-error orders have no field total
          void order.total
        },
        beforeReplace(order) {
          return { ...order, customer: order.customer.toUpperCase() }
        },
        beforeRead: ({ user }) => ({ owner: user.userId }),
      },
    })
    expect(typeof orders.hooks.beforeInsert).toBe('function')
  })
})
