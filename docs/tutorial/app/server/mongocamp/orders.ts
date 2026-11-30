import { ObjectId } from 'mongodb'
import { z } from 'zod'

export default defineMongocampCollection({
  name: 'orders',
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    customerId: z.instanceof(ObjectId),
    items: z.array(z.object({
      product: z.string().min(1),
      qty: z.int().min(1),
      price: z.number().min(0),
    })).min(1),
    // computed by a before-hook (step 5)
    total: z.number().min(0).optional(),
    status: z.enum(['open', 'paid', 'shipped']).default('open'),
  }),
  validation: 'error',
  // step 4: behaviours
  timestamps: { createdBy: true }, // createdAt, updatedAt and the user who created the order
  owner: true, // the owner is createdBy: every user sees and changes only the own orders
  softDelete: true, // a delete sets deletedAt, restore brings the order back
  versioned: true, // _v: a write based on an outdated order answers 409
  audit: true, // the history of every order
  protectedFields: ['total'], // clients cannot write it, the before-hook does
  // step 6: the lists the app shows
  indexes: ['status', ['customerId', '-createdAt']],
  // step 7: customerId refers to a customer
  refs: { customerId: 'customers' },
})
