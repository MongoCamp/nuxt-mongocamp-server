// 2.4: the customers the orders refer to (refs of playground_orders); a unique index on the name, created at the start
import { ObjectId } from 'mongodb'
import { z } from 'zod'

export default defineMongocampCollection({
  name: 'playground_customers',
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    name: z.string().min(1),
  }),
  validation: 'error',
  timestamps: true,
  indexes: [{ fields: { name: 1 }, unique: true }],
})
