import type { MongocampCollectionDefinition } from '@sfxcode/mongocamp-server-core'

/**
 * The declared collections of the standalone server (2.3.0): a schema per collection validates the documents written through the API and
 * becomes the validator of MongoDB (see the docs, "Declared Collections"). Empty by default; an image built from this app adds its
 * declarations here, e.g. with Zod (add `zod` to the dependencies of apps/server):
 *
 *   import { ObjectId } from 'mongodb'
 *   import { z } from 'zod'
 *   import { defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
 *
 *   export const declarations = [
 *     defineMongocampCollection({
 *       name: 'orders',
 *       schema: z.object({ _id: z.instanceof(ObjectId).optional(), customer: z.string(), qty: z.int().min(1) }),
 *       validation: 'error',
 *     }),
 *   ]
 */
export const declarations: MongocampCollectionDefinition[] = []
