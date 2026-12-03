import type { Document } from 'mongodb'
import type { ResolvedBehaviours } from './behaviours'
import { checkFieldPath, systemFields } from './behaviours'
import { CollectionSeparator, parseCollectionName } from './names'

/**
 * References of declared collections (2.4.0): which fields hold the `_id` of a document of another collection. A read with
 * `expand=customerId` replaces the id by the document — read with the grants and the scope of the target, never more than a direct read.
 *
 *   refs: {
 *     customerId: 'customers',              // one id
 *     tagIds: 'tags',                       // an array of ids (from the schema, or the value)
 *     'billing.accountId': 'crm:accounts',  // a nested field, a collection of another database
 *   }
 */

/**
 * The target collection (`name` or `database:name`), or an object with it. `many` (2.6.0) says that the field holds an array of ids when
 * the schema cannot tell (no schema of the field, a loose object); a schema that tells otherwise is an error.
 */
export type RefDeclaration = string | { readonly collection: string, readonly many?: boolean } | FileRefDeclaration

/**
 * A reference to a file of a GridFS bucket (2.11.0): `{ avatarId: { bucket: 'avatars', onDelete: 'delete-file' } }`. `expand` yields the
 * file information (and a signed link when the bucket declares `expandLinkSeconds`); `onDelete: 'delete-file'` deletes the file with the
 * document (a hard delete; a soft delete keeps it); `validateRefs` of the declaration checks on write that the file exists.
 */
export interface FileRefDeclaration {
  readonly bucket: string
  readonly onDelete?: 'keep' | 'delete-file'
  readonly many?: boolean
}

/** An expanded file reference (2.11.0). */
export interface ExpandedFile {
  _id: string
  filename: string
  length: number
  chunkSize: number
  uploadDate: string
  metadata: Record<string, unknown>
  /** A signed link (`/files/signed/<token>`, relative to the API) when the bucket declares `expandLinkSeconds`. */
  link?: string
}

export interface ResolvedRef {
  /** The field path of the reference. */
  field: string
  /** The target collection as the API names it (`name` or `database:name`). */
  collection: string
  /** An array of ids (from the schema); `undefined` when the schema does not tell, then the value decides. */
  many?: boolean
  /** A file reference (2.11.0): the bucket as the API names it; `collection` is its files collection then. */
  bucket?: string
  /** What a hard delete of the document does with the file (2.11.0), default keep. */
  onDelete?: 'keep' | 'delete-file'
}

/** At most this many references are expanded by one read. */
export const MaxExpands = 5

/** At most this many levels of references are expanded (2.10.0, `customerId.companyId.countryId`). */
export const MaxExpandDepth = 3

/** The JSON schema node of a field path, and whether the path goes through an array before its last part. */
function schemaAt(jsonSchema: Document | undefined, path: string): { node?: Document | undefined, throughArray: boolean } {
  let node: Document | undefined = jsonSchema
  let throughArray = false
  const parts = path.split('.')
  for (const [position, part] of parts.entries()) {
    const properties = node?.properties as Record<string, Document> | undefined
    node = properties?.[part]
    if (node === undefined) {
      return { throughArray }
    }
    if (position < parts.length - 1 && isArrayNode(node)) {
      throughArray = true
    }
  }
  return { node, throughArray }
}

function isArrayNode(node: Document): boolean {
  const types = [node.bsonType, node.type].flat().filter(type => type !== undefined)
  return types.includes('array')
}

/**
 * The references of a declaration. `jsonSchema` is the schema of the documents (MongoDB form) when the schema has one: it tells which
 * references are arrays. Refused: `_id`, a field a behaviour writes, a path through an array, an empty or invalid target.
 */
export function resolveRefs(refs: Readonly<Record<string, RefDeclaration>> | undefined, behaviours: ResolvedBehaviours, jsonSchema?: Document): ResolvedRef[] {
  if (refs === undefined) {
    return []
  }
  if (typeof refs !== 'object' || refs === null || Array.isArray(refs)) {
    throw new Error('refs must be an object of field: collection')
  }
  const written = new Map(systemFields(behaviours).map(field => [field.path, field.by]))
  return Object.entries(refs).map(([field, declaration]) => {
    checkFieldPath(field, 'a field of refs')
    const by = written.get(field)
    if (by !== undefined) {
      throw new Error(`refs: ${field} is written by ${by}, it cannot be a reference`)
    }
    if (typeof declaration === 'object' && declaration !== null && 'bucket' in declaration) {
      return resolveFileRef(field, declaration, jsonSchema)
    }
    const collection = typeof declaration === 'string' ? declaration : (declaration as { collection?: unknown } | null)?.collection as string | undefined
    const target = typeof collection === 'string' ? parseCollectionName(collection) : undefined
    if (target === undefined || target.name.trim() === '' || (target.database !== undefined && target.database.trim() === '') || target.name.includes(CollectionSeparator)) {
      throw new Error(`refs: the target of ${field} must be a collection name (name or database:name): ${JSON.stringify(declaration)}`)
    }
    const { node, throughArray } = schemaAt(jsonSchema, field)
    if (throughArray) {
      throw new Error(`refs: ${field} goes through an array, only the last part of a reference may be an array`)
    }
    const declaredMany = typeof declaration === 'object' && declaration !== null ? (declaration as { many?: boolean }).many : undefined
    if (declaredMany !== undefined && typeof declaredMany !== 'boolean') {
      throw new Error(`refs: many of ${field} must be a boolean`)
    }
    const schemaMany = node !== undefined ? isArrayNode(node) : undefined
    if (declaredMany !== undefined && schemaMany !== undefined && declaredMany !== schemaMany) {
      throw new Error(`refs: ${field} is declared with many: ${declaredMany}, but the schema says ${schemaMany ? 'an array' : 'no array'}`)
    }
    const many = schemaMany ?? declaredMany
    return { field, collection: collection!, ...(many !== undefined ? { many } : {}) }
  })
}

function resolveFileRef(field: string, declaration: FileRefDeclaration, jsonSchema?: Document): ResolvedRef {
  const unknown = Object.keys(declaration).filter(key => !['bucket', 'onDelete', 'many'].includes(key))
  if (unknown.length > 0) {
    throw new Error(`refs: ${field} has unknown options ${unknown.join(', ')} (known: bucket, onDelete, many)`)
  }
  const target = typeof declaration.bucket === 'string' ? parseCollectionName(declaration.bucket) : undefined
  if (target === undefined || target.name.trim() === '' || target.name.includes(CollectionSeparator)) {
    throw new Error(`refs: the bucket of ${field} must be a bucket name (name or database:name): ${JSON.stringify(declaration)}`)
  }
  if (declaration.onDelete !== undefined && declaration.onDelete !== 'keep' && declaration.onDelete !== 'delete-file') {
    throw new Error(`refs: onDelete of ${field} must be keep or delete-file`)
  }
  if (declaration.many !== undefined && typeof declaration.many !== 'boolean') {
    throw new Error(`refs: many of ${field} must be a boolean`)
  }
  const { node, throughArray } = schemaAt(jsonSchema, field)
  if (throughArray) {
    throw new Error(`refs: ${field} goes through an array, only the last part of a reference may be an array`)
  }
  const many = (node !== undefined ? isArrayNode(node) : undefined) ?? declaration.many
  return {
    field,
    collection: `${declaration.bucket}.files`,
    bucket: declaration.bucket,
    ...(declaration.onDelete !== undefined ? { onDelete: declaration.onDelete } : {}),
    ...(many !== undefined ? { many } : {}),
  }
}

// ----- types -----

/**
 * What a read can expand (2.10.0): a reference, or a path through a reference into the references of its target
 * (`customerId.companyId`). The levels below the first are not typed here (their documents are `Record<string, unknown>`).
 */
export type ExpandPath<Refs> = (keyof Refs & string) | `${keyof Refs & string}.${string}`

/** The references of the first level of expand paths: `'customerId.companyId'` → `'customerId'`. */
export type ExpandHead<K extends string, Refs> = { [R in keyof Refs & string]: K extends R | `${R}.${string}` ? R : never }[keyof Refs & string]

/** The target collection names of a refs declaration: `{ customerId: 'customers' }`. */
export type RefTargets<R> = { -readonly [K in keyof R]: R[K] extends string ? R[K] : R[K] extends { collection: infer C extends string } ? C : R[K] extends { bucket: string } ? FileTarget : never }

/** The target of a file reference in `RefTargets` (2.11.0): expanded to `ExpandedFile`. */
export type FileTarget = '#file'

/** The refs of a declaration as field → target collection name (`{}` without refs). */
export type InferRefs<D> = D extends { refs: infer R } ? RefTargets<R> : Record<never, never>

type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** The value an expanded reference becomes: the target document or `null`; an array of ids becomes an array of documents. */
type ExpandedValue<V, Target> = NonNullable<V> extends readonly unknown[] ? Target[] : Target | null

/** `T` with the value at the dot path `P` expanded to `Target` (optional fields stay optional). */
type ExpandAt<T, P extends string, Target> = P extends `${infer Head}.${infer Rest}`
  ? Head extends keyof T
    ? { [K in keyof T]: K extends Head ? ExpandAt<NonNullable<T[K]>, Rest, Target> | Extract<T[K], null | undefined> : T[K] }
    : T
  : P extends keyof T
    ? { [K in keyof T]: K extends P ? ExpandedValue<T[K], Target> : T[K] }
    : Simplify<T & { [K in P]?: Target | Target[] | null }>

type ExpandAll<T, Refs, Keys, Collections> = Keys extends readonly [infer First extends string, ...infer Rest]
  ? ExpandAll<ExpandAt<T, First, First extends keyof Refs ? (Refs[First] extends FileTarget ? ExpandedFile : Refs[First] extends keyof Collections ? Collections[Refs[First]] : Record<string, unknown>) : Record<string, unknown>>, Refs, Rest, Collections>
  : T

type UnionToTuple<U, Last = LastOf<U>> = [U] extends [never] ? [] : [...UnionToTuple<Exclude<U, Last>>, Last]
type LastOf<U> = ((U extends unknown ? (value: () => U) => void : never) extends (value: infer I) => void ? I : never) extends () => infer L ? L : never

/**
 * A document with the references `K` expanded: `ExpandedDocument<Order, { customerId: 'customers' }, 'customerId', { customers: Customer }>`
 * has `customerId: Customer | null`. A target without a known type is `Record<string, unknown>`.
 */
export type ExpandedDocument<T, Refs, K extends keyof Refs & string, Collections = Record<never, never>> = ExpandAll<T, Refs, UnionToTuple<K>, Collections>
