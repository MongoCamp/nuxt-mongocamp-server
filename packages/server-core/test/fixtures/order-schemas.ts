import { type } from 'arktype'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

/** The same order in each library: ObjectId, text, whole qty >= 1 with default, price, enum, date, optional tags, items, nullable note, literal, nested zip, union. */
export const orderSchemas = {
  zod: z.object({
    _id: z.instanceof(ObjectId).optional(),
    customer: z.string().min(1),
    qty: z.int().min(1).default(1),
    price: z.number().positive(),
    status: z.enum(['open', 'done']),
    createdAt: z.date(),
    tags: z.array(z.string()).optional(),
    items: z.array(z.object({ sku: z.string(), n: z.int() })),
    note: z.string().nullable(),
    kind: z.literal('order'),
    address: z.object({ zip: z.string().regex(/^\d{5}$/) }).optional(),
    ref: z.union([z.string(), z.number()]),
  }),
  arktype: type({
    '_id?': type.instanceOf(ObjectId),
    'customer': 'string > 0',
    'qty': type('number.integer >= 1').default(1),
    'price': 'number > 0',
    'status': '"open" | "done"',
    'createdAt': 'Date',
    'tags?': 'string[]',
    'items': type({ sku: 'string', n: 'number.integer' }).array(),
    'note': 'string | null',
    'kind': '"order"',
    'address?': { zip: /^\d{5}$/ },
    'ref': 'string | number',
  }),
}
