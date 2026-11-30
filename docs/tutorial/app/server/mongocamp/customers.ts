import { ObjectId } from 'mongodb'
import { z } from 'zod'

export default defineMongocampCollection({
  name: 'customers',
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    name: z.string().min(1),
    email: z.email(),
  }),
  // step 3: refuse invalid documents (the default `'warn'` stores them and logs a warning)
  validation: 'error',
  // step 4: createdAt and updatedAt
  timestamps: true,
  // step 6: one customer per email address
  indexes: [{ fields: { email: 1 }, unique: true }],
})
