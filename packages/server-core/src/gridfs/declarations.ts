import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { Document } from 'mongodb'
import type { AuthorizedUser } from '../auth/model'
import { actingIdentity } from '../auth/model'
import { isPlainObject } from '../bson/request'
import type { AccessOperation, AccessRules, ResolvedAccess } from '../collections/access'
import { evaluateRule, resolveAccess } from '../collections/access'
import { issuePath, toSchemaValues } from '../collections/declarations'
import { checkFieldPath } from '../collections/behaviours'
import { CollectionSeparator, databaseOf, parseCollectionName } from '../collections/names'
import { deletePath, setPath } from '../collections/protect'
import type { MongocampContext } from '../context'
import { combineScopes } from '../documents/scope'
import type { MongocampFeature } from '../features'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'

/**
 * Declared buckets (2.11.0): limits, allowed types, typed metadata and access rules of a GridFS bucket, next to the bucket grants (which
 * apply first, as for collections). A Nuxt application keeps them in `server/mongocamp/buckets/<name>.ts`; a standalone host registers
 * them with `server.use(buckets([...]))`. Undeclared buckets behave as before.
 *
 *   export default defineMongocampBucket({
 *     name: 'avatars',
 *     maxBytes: 2_000_000,
 *     mimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
 *     metadata: z.object({ alt: z.string().optional() }),
 *     owner: true,
 *     variants: { widths: [64, 320], formats: ['webp'] },
 *   })
 */

export type VariantFit = 'cover' | 'contain' | 'fill' | 'inside' | 'outside'
export type VariantFormat = 'webp' | 'avif' | 'jpeg' | 'png'

/** The parameters of an image variant (`?w=320&h=320&fit=cover&format=webp`). */
export interface VariantParams {
  w?: number
  h?: number
  fit?: VariantFit
  format?: VariantFormat
  quality?: number
}

export interface BucketVariants {
  /** The widths a client may ask for (`w`). */
  widths?: readonly number[]
  /** The heights a client may ask for (`h`). */
  heights?: readonly number[]
  /** The output formats a client may ask for (default webp, jpeg, png). */
  formats?: readonly VariantFormat[]
  /** Named variants (`?preset=thumb`), always allowed. */
  presets?: Readonly<Record<string, VariantParams>>
}

export interface MongocampBucketDefinition<M extends StandardSchemaV1 = StandardSchemaV1> {
  /** The name of the bucket, without database. */
  name: string
  /** The database of the bucket, the default database when omitted. */
  database?: string
  /** The largest file in bytes (413 above it); the global `GRIDFS_UPLOAD_MAX_BYTES` applies too. */
  maxBytes?: number
  /** The allowed types (`image/png`, `image/*`), checked against the content of the file, not only its name (415 otherwise). */
  mimeTypes?: readonly string[]
  /** The schema of the metadata of the files (Standard Schema); invalid metadata is refused with 400. */
  metadata?: M
  /** Files belong to the user who uploaded them (`metadata.owner`, or `{ field }`): others neither see nor change them (administrators do). */
  owner?: boolean | { field?: string }
  /** Access rules on the files (as for collections): `read`/`update`/`delete` answer a boolean or a filter of the files document. */
  access?: AccessRules
  /** The image variants clients may ask for (needs the optional dependency `sharp`). */
  variants?: BucketVariants
  /** The lifetime in seconds of the signed link that an `expand` of a file reference adds; no link without. */
  expandLinkSeconds?: number
  /** Where the declaration comes from (a file), for the messages; set by the Nuxt module. */
  source?: string
}

/** The metadata type of a declared bucket: `InferBucketMetadata<typeof avatars>`. */
export type InferBucketMetadata<D> = D extends { metadata: infer S extends StandardSchemaV1 } ? StandardSchemaV1.InferOutput<S> : Record<string, unknown>

export interface DeclaredBucket {
  definition: MongocampBucketDefinition
  databaseName: string
  /** The metadata field of the owner, when `owner` is set. */
  ownerField?: string
  access?: ResolvedAccess
}

const variantFormats: readonly VariantFormat[] = ['webp', 'avif', 'jpeg', 'png']
const variantFits: readonly VariantFit[] = ['cover', 'contain', 'fill', 'inside', 'outside']

function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  const props = (value as { '~standard'?: { version?: unknown, validate?: unknown } } | null)?.['~standard']
  return props !== undefined && props.version === 1 && typeof props.validate === 'function'
}

function positiveIntegers(value: unknown, what: string): void {
  if (value !== undefined && (!Array.isArray(value) || value.length === 0 || !value.every(entry => Number.isInteger(entry) && entry > 0 && entry <= 10_000))) {
    throw new Error(`${what} must be a list of whole numbers from 1 to 10000`)
  }
}

/** Checks the parameters of a variant (also of a preset). */
export function checkVariantParams(params: VariantParams, what: string): VariantParams {
  for (const key of Object.keys(params)) {
    if (!['w', 'h', 'fit', 'format', 'quality'].includes(key)) {
      throw new Error(`${what} has an unknown parameter ${key} (known: w, h, fit, format, quality)`)
    }
  }
  for (const key of ['w', 'h'] as const) {
    if (params[key] !== undefined && (!Number.isInteger(params[key]) || params[key]! <= 0 || params[key]! > 10_000)) {
      throw new Error(`${what}: ${key} must be a whole number from 1 to 10000`)
    }
  }
  if (params.fit !== undefined && !variantFits.includes(params.fit)) {
    throw new Error(`${what}: fit must be one of ${variantFits.join(', ')}`)
  }
  if (params.format !== undefined && !variantFormats.includes(params.format)) {
    throw new Error(`${what}: format must be one of ${variantFormats.join(', ')}`)
  }
  if (params.quality !== undefined && (!Number.isInteger(params.quality) || params.quality < 1 || params.quality > 100)) {
    throw new Error(`${what}: quality must be a whole number from 1 to 100`)
  }
  return params
}

/** Declares a bucket and checks the declaration. */
export function defineMongocampBucket<const D extends MongocampBucketDefinition>(definition: D): D {
  const where = definition.source !== undefined ? ` (${definition.source})` : ''
  const fail = (message: string): never => {
    throw new Error(`the declared bucket ${String(definition.name)}: ${message}${where}`)
  }
  if (typeof definition.name !== 'string' || definition.name.trim() === '' || definition.name.includes(CollectionSeparator) || definition.name.endsWith('.variants')) {
    throw new Error(`the declared bucket needs a name without "${CollectionSeparator}" and not ending with .variants${where}: ${String(definition.name)}`)
  }
  if (definition.maxBytes !== undefined && (!Number.isInteger(definition.maxBytes) || definition.maxBytes <= 0)) {
    fail('maxBytes must be a positive whole number')
  }
  if (definition.mimeTypes !== undefined && (!Array.isArray(definition.mimeTypes) || definition.mimeTypes.length === 0 || !definition.mimeTypes.every(type => typeof type === 'string' && /^[\w.+-]+\/(?:[\w.+-]+|\*)$|^\*$/.test(type)))) {
    fail('mimeTypes must be a list of types like image/png or image/*')
  }
  if (definition.metadata !== undefined && !isStandardSchema(definition.metadata)) {
    fail('metadata must be a Standard Schema (Zod 4, Valibot, ArkType, ...)')
  }
  if (definition.owner !== undefined && typeof definition.owner !== 'boolean') {
    if (!isPlainObject(definition.owner) || Object.keys(definition.owner).some(key => key !== 'field')) {
      fail('owner must be true or { field }')
    }
    if (definition.owner.field !== undefined) {
      checkFieldPath(definition.owner.field, 'owner.field')
    }
  }
  try {
    resolveAccess(definition.access)
  }
  catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
  const variants = definition.variants
  if (variants !== undefined) {
    if (!isPlainObject(variants) || Object.keys(variants).some(key => !['widths', 'heights', 'formats', 'presets'].includes(key))) {
      fail('variants must be { widths, heights, formats, presets }')
    }
    positiveIntegers(variants.widths, 'variants.widths')
    positiveIntegers(variants.heights, 'variants.heights')
    if (variants.formats !== undefined && (!Array.isArray(variants.formats) || !variants.formats.every(format => variantFormats.includes(format)))) {
      fail(`variants.formats must be a list of ${variantFormats.join(', ')}`)
    }
    for (const [name, params] of Object.entries(variants.presets ?? {})) {
      checkVariantParams(params, `variants.presets.${name}`)
    }
  }
  if (definition.expandLinkSeconds !== undefined && (!Number.isInteger(definition.expandLinkSeconds) || definition.expandLinkSeconds <= 0)) {
    fail('expandLinkSeconds must be a positive whole number')
  }
  return definition
}

export const DefaultOwnerField = 'owner'

/** The declared buckets of a server by database and name; `context.buckets`. */
export class BucketRegistry {
  private readonly entries = new Map<string, DeclaredBucket>()

  private static key(databaseName: string, name: string): string {
    return `${databaseName}${CollectionSeparator}${name}`
  }

  /** The declaration of a bucket as the routes name it (`avatars`, `otherdb:avatars`). */
  resolve(context: Pick<MongocampContext, 'database'>, bucket: string): DeclaredBucket | undefined {
    if (this.entries.size === 0) {
      return undefined
    }
    const name = parseCollectionName(bucket)
    return this.entries.get(BucketRegistry.key(databaseOf(context.database, name).databaseName, name.name))
  }

  all(): DeclaredBucket[] {
    return [...this.entries.values()]
  }

  get size(): number {
    return this.entries.size
  }

  /** Adds declarations, all or none; the returned function removes them. */
  add(declared: DeclaredBucket[]): () => void {
    const keys = declared.map(entry => BucketRegistry.key(entry.databaseName, entry.definition.name))
    for (const [index, key] of keys.entries()) {
      if (this.entries.has(key) || keys.indexOf(key) !== index) {
        throw new Error(`the bucket ${key} is declared twice`)
      }
    }
    for (const [index, entry] of declared.entries()) {
      this.entries.set(keys[index]!, entry)
    }
    return () => {
      for (const key of keys) {
        this.entries.delete(key)
      }
    }
  }
}

/** Registers declared buckets (`server.use(buckets([avatars]))`); stopped by `server.close()`. */
export function buckets(definitions: MongocampBucketDefinition[]): MongocampFeature {
  const names = definitions.map(definition => (definition.database !== undefined ? `${definition.database}${CollectionSeparator}` : '') + definition.name).sort()
  return {
    name: `buckets(${names.join(',')})`,
    setup: (context) => {
      const declared = definitions.map((definition): DeclaredBucket => {
        defineMongocampBucket(definition)
        const access = resolveAccess(definition.access)
        const owner = definition.owner === true ? DefaultOwnerField : typeof definition.owner === 'object' ? definition.owner.field ?? DefaultOwnerField : undefined
        return {
          definition,
          databaseName: databaseOf(context.database, { database: definition.database, name: definition.name }).databaseName,
          ...(owner !== undefined ? { ownerField: owner } : {}),
          ...(access !== undefined ? { access } : {}),
        }
      })
      return context.buckets.add(declared)
    },
  }
}

/** The scope of the files a caller may read, update or delete in a declared bucket (owner and access rules); empty when nothing applies. */
export async function fileScope(declared: DeclaredBucket | undefined, user: AuthorizedUser, bucket: string, operation: Exclude<AccessOperation, 'create'>): Promise<Document> {
  if (declared === undefined) {
    return {}
  }
  const { user: acting, isAdmin } = actingIdentity(user)
  const scopes: Document[] = []
  if (declared.ownerField !== undefined && !isAdmin) {
    scopes.push({ [`metadata.${declared.ownerField}`]: acting.userId })
  }
  const access = declared.access
  if (access !== undefined && !(access.adminBypass && isAdmin)) {
    const decision = await evaluateRule(access.rules[operation], { user: acting, isAdmin, collectionName: bucket, operation })
    if (!decision.allowed) {
      throw MongocampError.forbidden(`the access rules of the bucket ${bucket} do not allow ${operation === 'read' ? 'reading' : `to ${operation}`} for this user`, ErrorCodes.accessDenied)
    }
    if (decision.scope !== undefined) {
      scopes.push(decision.scope)
    }
  }
  return combineScopes({}, scopes)
}

/**
 * The metadata of an upload or a change in a declared bucket: validated by its schema (400 with the issues), the owner set to the caller
 * (a sent owner is replaced; a change keeps the stored one), and the `create` rule asked (403).
 */
export async function checkedMetadata(declared: DeclaredBucket, user: AuthorizedUser, bucket: string, input: { filename: string, metadata: Document, storedOwner?: unknown }, operation: 'create' | 'update'): Promise<Document> {
  const { user: acting, isAdmin } = actingIdentity(user)
  const ownerField = declared.ownerField
  // a sent owner is never taken
  let metadata: Document = structuredClone(input.metadata)
  if (ownerField !== undefined) {
    deletePath(metadata, ownerField)
  }
  const schema = declared.definition.metadata
  if (schema !== undefined) {
    const result = await schema['~standard'].validate(toSchemaValues(metadata))
    if (result.issues !== undefined) {
      throw MongocampError.validation(result.issues.map(issue => ({ path: issuePath(issue.path), message: issue.message })), `the metadata does not match the schema of the bucket ${bucket}`)
    }
    if (!isPlainObject(result.value)) {
      throw MongocampError.badRequest(`the metadata schema of the bucket ${bucket} does not answer an object`)
    }
    metadata = { ...result.value }
  }
  if (ownerField !== undefined) {
    setPath(metadata, ownerField, operation === 'update' && input.storedOwner !== undefined ? input.storedOwner : acting.userId)
  }
  const access = declared.access
  if (operation === 'create' && access?.rules.create !== undefined && !(access.adminBypass && isAdmin)) {
    const decision = await evaluateRule(access.rules.create, { user: acting, isAdmin, collectionName: bucket, operation: 'create', document: { filename: input.filename, metadata } })
    if (!decision.allowed) {
      throw MongocampError.forbidden(`the access rules of the bucket ${bucket} do not allow to create for this user`, ErrorCodes.accessDenied)
    }
  }
  return metadata
}
