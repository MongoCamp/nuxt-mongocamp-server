// a declared collection (2.3.0): the schema types the documents for the client (MongocampCollections['playground_orders']), validates the
// documents written through the API and becomes the validator of MongoDB. The file name is the key of the types, the name the collection.
// z.object keeps only the declared fields (and types them strictly); z.looseObject would keep others too, typed as unknown.
import { ObjectId } from 'mongodb'
import { z } from 'zod'

export default defineMongocampCollection({
  name: 'playground_orders',
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    customer: z.string().min(1),
    qty: z.int().min(1).default(1),
    status: z.enum(['open', 'done']).default('open'),
    createdBy: z.string().optional(),
  }),
  validation: 'error',
})
