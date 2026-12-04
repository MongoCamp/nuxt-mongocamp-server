// The example of docs/guide/coming-from-mongoose.md (3.0.0: one source for the page and test/contract/mongoose-examples.test.ts).
import { defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
// #region declaration
// server/mongocamp/orders.ts
import { ObjectId } from 'mongodb'
import { z } from 'zod'

export default defineMongocampCollection({
  name: 'orders',
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    customer: z.string().min(1),
    qty: z.int().min(1).default(1),
    status: z.enum(['open', 'done']).default('open'),
  }),
  validation: 'error',
  timestamps: { createdBy: true, updatedBy: true },
  owner: { read: 'all' },
  softDelete: true,
  versioned: true,
  audit: true,
})
// #endregion declaration
