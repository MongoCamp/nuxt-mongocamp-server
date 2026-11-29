/**
 * The documents of the declared collections by name (2.3.0). Empty here; the module adds the declarations of `server/mongocamp/*.ts`
 * (`.nuxt/types/mongocamp-collections.d.ts`), an application without the module's scan (external server) can add its own:
 *
 *   declare global { interface MongocampCollections { orders: Order } }
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface MongocampCollections {}
}

/** The names of the declared collections. */
export type MongocampCollectionName = keyof MongocampCollections & string

/** The document type of a declared collection. */
export type MongocampDocument<N extends MongocampCollectionName> = MongocampCollections[N]
