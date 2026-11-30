import { z } from 'zod'

export default defineMongocampCollection({
  name: 'notes',
  schema: z.object({ text: z.string().min(1) }),
  validation: 'error',
  owner: true,
  timestamps: true,
})
