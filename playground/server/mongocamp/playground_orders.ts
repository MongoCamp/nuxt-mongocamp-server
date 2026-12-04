// a declared collection (2.3.0): the schema types the documents for the client (MongocampCollections['playground_orders']), validates the
// documents written through the API and becomes the validator of MongoDB. The file name is the key of the types, the name the collection.
// z.object keeps only the declared fields (and types them strictly); z.looseObject would keep others too, typed as unknown.
import { ObjectId } from 'mongodb'
import { z } from 'zod'

export default defineMongocampCollection({
  name: 'playground_orders',
  schema: z.object({
    customer: z.string().min(1),
    qty: z.int().min(1).default(1),
    status: z.enum(['open', 'done']).default('open'),
    // 2.4: a reference to playground_customers, expanded on reads with expand: ['customerId']
    customerId: z.instanceof(ObjectId).optional(),
  }),
  validation: 'error',
  // 2.3: behaviours, one flag each; createdBy is the owner, the version goes with every edit of the typed composable
  timestamps: { createdBy: true, updatedBy: true },
  owner: { read: 'all' },
  softDelete: true,
  versioned: true,
  audit: true,
  // 2.4: indexes created at the start, references for expand
  indexes: ['status', ['customerId', '-createdAt']],
  refs: { customerId: 'playground_customers' },
  // 3.0: hooks typed by the schema, no casts (order.customer is a string)
  hooks: {
    beforeInsert(order) {
      order.customer = order.customer.trim()
    },
  },
})
