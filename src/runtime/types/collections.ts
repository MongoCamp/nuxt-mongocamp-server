import type { ExpandedDocument, ExpandHead, ExpandPath } from '@sfxcode/mongocamp-server-core'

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
  /** The metadata of the files of the declared buckets (2.11.0, `server/mongocamp/buckets/<name>.ts`): `{ avatars: { alt?: string } }`. */
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface MongocampBuckets {}
  /** The references of the declared collections (2.4.0): `{ orders: { customerId: 'customers' } }`. */
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface MongocampCollectionRefs {}
  /** The views of the declared collections (2.10.0): `{ orders: { openByCustomer: { params, result } } }`. */
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface MongocampCollectionViews {}
}

/** The names of the declared collections. */
export type MongocampCollectionName = keyof MongocampCollections & string

/** The stored document type of a declared collection. */
export type MongocampDocument<N extends MongocampCollectionName> = MongocampCollections[N]

/** The written document type of a declared collection. */
export type MongocampDocumentInput<N extends MongocampCollectionName> = N extends keyof MongocampCollectionInputs ? MongocampCollectionInputs[N] : MongocampCollections[N]

/** The references of a declared collection: field → target collection name (`{}` without refs). */
export type MongocampRefs<N extends MongocampCollectionName> = N extends keyof MongocampCollectionRefs ? MongocampCollectionRefs[N] : Record<never, never>

/** The views of a declared collection: name → `{ params, result }` (`{}` without views). */
export type MongocampViews<N extends MongocampCollectionName> = N extends keyof MongocampCollectionViews ? MongocampCollectionViews[N] : Record<never, never>

/** The fields of a declared collection that a read can expand. */
export type MongocampRefName<N extends MongocampCollectionName> = keyof MongocampRefs<N> & string

/** What a read of a declared collection can expand (2.10.0): a reference or a path through references (`customerId.companyId`). */
export type MongocampExpandPath<N extends MongocampCollectionName> = ExpandPath<MongocampRefs<N>>

/**
 * A document of a declared collection with the references `K` expanded (target document or `null`, arrays of documents). For nested paths
 * (2.10.0) the first level is typed, deeper levels are `Record<string, unknown>`.
 */
export type MongocampExpandedDocument<N extends MongocampCollectionName, K extends MongocampExpandPath<N>> = ExpandedDocument<MongocampDocument<N>, MongocampRefs<N>, ExpandHead<K, MongocampRefs<N>>, MongocampCollections>

/** 3.0.0: the short name of `MongocampExpandedDocument`, as in the generated global type (`MongocampExpanded<'orders', 'customerId'>`). */
export type MongocampExpanded<N extends MongocampCollectionName, K extends MongocampExpandPath<N>> = MongocampExpandedDocument<N, K>
