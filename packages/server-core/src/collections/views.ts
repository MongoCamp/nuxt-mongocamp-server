import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { Document } from 'mongodb'
import type { UserInformation } from '../auth/model'

/**
 * Declared views (2.10.0): named, read-only aggregations of a declared collection, with typed parameters and results.
 *
 *   defineMongocampCollection({
 *     name: 'orders',
 *     schema,
 *     views: {
 *       openByCustomer: defineMongocampView({
 *         params: z.object({ customer: z.string() }),
 *         pipeline: ({ customer }) => [{ $match: { customer, status: 'open' } }, { $sort: { createdAt: -1 } }],
 *       }),
 *     },
 *   })
 *
 * `POST …/collections/orders/views/openByCustomer` with `{ params }` runs it: the parameters are validated (400 with the issues), the
 * caller's read scope of the collection comes first (grants, owner, tenant, access rules, soft delete), fields the caller may not read
 * are removed before the pipeline, and collections of `$lookup` / `$unionWith` need the read grant — like the aggregation route, but the
 * pipeline is the server's. The client calls it typed: `useMongocampCollection('orders').view('openByCustomer', { customer: 'Ada' })`.
 */

export interface ViewContext {
  user: UserInformation
  collectionName: string
}

export interface MongocampViewDefinition<P extends StandardSchemaV1 | undefined = StandardSchemaV1 | undefined, R extends StandardSchemaV1 | undefined = StandardSchemaV1 | undefined> {
  /** The parameters (a Standard Schema), validated before the pipeline is built; none when omitted. */
  params?: P
  /** The type of the results for the client (a Standard Schema; not validated at runtime); `Record<string, unknown>` when omitted. */
  result?: R
  /** The stages (MongoDB syntax) for the validated parameters. */
  pipeline: (params: P extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<P> : undefined, context: ViewContext) => Document[] | Promise<Document[]>
  description?: string
}

/** Declares a view with the types of its parameters for the pipeline function. */
export function defineMongocampView<P extends StandardSchemaV1 | undefined = undefined, R extends StandardSchemaV1 | undefined = undefined>(view: MongocampViewDefinition<P, R>): MongocampViewDefinition<P, R> {
  return view
}

/** Any view of a declaration (the pipeline's parameters are typed by `defineMongocampView`). */
export interface AnyViewDefinition {
  params?: StandardSchemaV1
  result?: StandardSchemaV1
  pipeline: (params: never, context: ViewContext) => Document[] | Promise<Document[]>
  description?: string
}

export interface ResolvedView {
  name: string
  definition: MongocampViewDefinition
}

const viewName = /^[A-Z][\w-]{0,63}$/i

function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  const props = (value as { '~standard'?: { version?: unknown, validate?: unknown } } | null)?.['~standard']
  return props !== undefined && props.version === 1 && typeof props.validate === 'function'
}

/** Resolves and checks the `views` of a declaration; empty without. */
export function resolveViews(views: unknown): ResolvedView[] {
  if (views === undefined) {
    return []
  }
  if (typeof views !== 'object' || views === null || Array.isArray(views)) {
    throw new Error('views must be an object of view names and their definitions')
  }
  return Object.entries(views).map(([name, definition]) => {
    if (!viewName.test(name)) {
      throw new Error(`the view name ${name} must start with a letter and contain letters, digits, _ or - (at most 64)`)
    }
    if (typeof definition !== 'object' || definition === null || typeof (definition as MongocampViewDefinition).pipeline !== 'function') {
      throw new Error(`the view ${name} needs a pipeline function`)
    }
    const { params, result } = definition as MongocampViewDefinition
    if (params !== undefined && !isStandardSchema(params)) {
      throw new Error(`the params of the view ${name} must be a Standard Schema`)
    }
    if (result !== undefined && !isStandardSchema(result)) {
      throw new Error(`the result of the view ${name} must be a Standard Schema`)
    }
    return { name, definition: definition as MongocampViewDefinition }
  })
}

// ----- types -----

// a view without params / result has the constraint itself inferred (`StandardSchemaV1`): no params, untyped results
type ParamsOf<V> = V extends { params?: infer P extends StandardSchemaV1 } ? (StandardSchemaV1 extends P ? undefined : StandardSchemaV1.InferInput<P>) : undefined
type ResultOf<V> = V extends { result?: infer R extends StandardSchemaV1 } ? (StandardSchemaV1 extends R ? Record<string, unknown> : StandardSchemaV1.InferOutput<R>) : Record<string, unknown>

/** The views of a declaration: name → `{ params, result }` (2.10.0), for the typed client. */
export type InferViews<D> = D extends { views: infer V } ? { [K in keyof V & string]: { params: ParamsOf<V[K]>, result: ResultOf<V[K]> } } : Record<never, never>
