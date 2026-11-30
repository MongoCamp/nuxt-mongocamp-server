import type { ExpandedDocument } from '@sfxcode/mongocamp-server-core'

/**
 * The documents of the declared collections by name (2.3.0). Empty here; the module adds the declarations of `server/mongocamp/*.ts`
 * (`.nuxt/types/mongocamp-collections.d.ts`), an application without the module's scan (external server) can add its own:
 *
 *   declare global { interface MongocampCollections { orders: Order } }
 */
declare global {
  /** The documents as they are stored (the output of the schema). */
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface MongocampCollections {}
  /** The documents as they are written (the input of the schema: fields with a default are optional); falls back to the stored type. */
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface MongocampCollectionInputs {}
  /** The references of the declared collections (2.4.0): `{ orders: { customerId: 'customers' } }`. */
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface MongocampCollectionRefs {}
}

/** The names of the declared collections. */
export type MongocampCollectionName = keyof MongocampCollections & string

/** The stored document type of a declared collection. */
export type MongocampDocument<N extends MongocampCollectionName> = MongocampCollections[N]

/** The written document type of a declared collection. */
export type MongocampDocumentInput<N extends MongocampCollectionName> = N extends keyof MongocampCollectionInputs ? MongocampCollectionInputs[N] : MongocampCollections[N]

/** The references of a declared collection: field → target collection name (`{}` without refs). */
export type MongocampRefs<N extends MongocampCollectionName> = N extends keyof MongocampCollectionRefs ? MongocampCollectionRefs[N] : Record<never, never>

/** The fields of a declared collection that a read can expand. */
export type MongocampRefName<N extends MongocampCollectionName> = keyof MongocampRefs<N> & string

/** A document of a declared collection with the references `K` expanded (target document or `null`, arrays of documents). */
export type MongocampExpandedDocument<N extends MongocampCollectionName, K extends MongocampRefName<N>> = ExpandedDocument<MongocampDocument<N>, MongocampRefs<N>, K, MongocampCollections>
