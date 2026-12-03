import { z } from 'zod'

// step 11: pictures of the customers — small images only, each user sees the files they uploaded
export default defineMongocampBucket({
  name: 'avatars',
  maxBytes: 500_000,
  mimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
  metadata: z.object({ alt: z.string().max(100).optional() }),
  owner: true,
})
