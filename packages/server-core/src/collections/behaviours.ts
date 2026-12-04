import type { Document } from 'mongodb'
import type { UserInformation } from '../auth/model'
import type { DraftsOptions, ResolvedDrafts } from './drafts'
import { DraftFields, resolveDrafts } from './drafts'
import type { EmbeddingOptions, ResolvedEmbedding } from './embedding'
import { resolveEmbedding } from './embedding'

/**
 * Behaviours of declared collections (2.3.0): one flag each in `defineMongocampCollection`, with working defaults; an options object
 * renames the fields (dot paths for nested fields, e.g. `metaData.created`).
 *
 *   defineMongocampCollection({ name: 'orders', schema, timestamps: true, owner: true, softDelete: true, versioned: true, audit: true })
 *
 * The fields a behaviour writes ("system fields") are not part of the schema: the server writes them, clients cannot, and the document
 * types and the validator of MongoDB get them added.
 */

/** `true` for the default name of a field, or its (dot) path. */
type FieldOption = true | string

export interface TimestampsOptions {
  /** Default `createdAt`. */
  createdAt?: FieldOption
  /** Default `updatedAt`. */
  updatedAt?: FieldOption
  /** The user who created the document (`true`: `createdBy`); not written unless set. */
  createdBy?: FieldOption
  /** The user of the last change (`true`: `updatedBy`); not written unless set. */
  updatedBy?: FieldOption
  /**
   * An insert by an administrator — also one acting for a user (`X-AUTH-ACT-AS`) — keeps the values it sends for these fields (2.7.0;
   * imports and restores keep their creation time and users); missing ones are written as usual. Other callers cannot send them.
   * Default false.
   */
  preserveOnInsert?: boolean
  /**
   * An update or replace by an administrator — also one acting for a user — keeps the `updatedAt` / `updatedBy` it sends (2.8.0; scripts
   * that mark their writes or keep the change time of a document); missing ones are written as usual. With `versioned` in mode
   * `timestamp` a sent `updatedAt` is also the expected version, so such a write is checked and does not advance the version. Default false.
   */
  preserveOnUpdate?: boolean
}

/** The documents a user may read when the read rule is a function: a filter combined with every read (it can only narrow). */
export type ReadScope = (context: { user: UserInformation, collectionName: string }) => Document | Promise<Document>

export interface OwnerOptions {
  /** The field with the user id of the owner; default the `createdBy` field of `timestamps`, else `owner`. */
  field?: string
  /** Who reads: `own` (default) the owner only, `all` everybody with the read grant, or a function. Writes are always the owner's. */
  read?: 'own' | 'all' | ReadScope
  /** Administrators read and write every document (default true). */
  adminBypass?: boolean
  /**
   * An insert by an administrator — also one acting for a user (`X-AUTH-ACT-AS`) — keeps the owner it sends (2.7.0; imports that create
   * documents for their users); without one the user of the request owns the document as usual. Default false.
   */
  preserveOnInsert?: boolean
}

/** The tenant of a user (2.10.0): a text (e.g. an organisation id), or null when the user belongs to none. */
export type TenantOf = (context: { user: UserInformation, collectionName: string }) => string | null | Promise<string | null>

export interface TenantOptions {
  /** The field with the tenant of a document, default `tenant`. */
  field?: string
  /** The tenant of the user of a request; a user without one (null) gets 403 on the collection. */
  of: TenantOf
  /** Administrators read and write the documents of every tenant (default true). */
  adminBypass?: boolean
}

/**
 * Full-text search (2.10.0): the fields of a text index that the server manages, with weights (`{ title: 10, body: 1 }`, or a list of
 * fields with weight 1). Reads take `q` (MongoDB `$text`) and are sorted by relevance unless a sort is given.
 */
export interface SearchOptions {
  fields: readonly string[] | Readonly<Record<string, number>>
  /** The language of the stemming and the stop words (MongoDB `default_language`), default `english`; `none` for neither. */
  language?: string
}

export interface SoftDeleteOptions {
  /** Default `deletedAt`. */
  field?: string
  /** Deletes soft-deleted documents for good after this many days (a TTL index); default never. */
  purgeAfterDays?: number
}

export interface VersionedOptions {
  /** `counter` (default): a number `_v` that every write increases; `timestamp`: the `updatedAt` field of `timestamps` is the version. */
  mode?: 'counter' | 'timestamp'
  /** The counter field (mode `counter`), default `_v`. */
  field?: string
  /** A replace or partial update without version is refused (428) instead of overwriting (default false). */
  required?: boolean
}

export interface AuditOptions {
  /** How long the audit records are kept, default 365 days. */
  retentionDays?: number
}

/** The behaviour flags of a declaration. */
export interface BehaviourFlags {
  timestamps?: boolean | TimestampsOptions
  owner?: boolean | OwnerOptions
  softDelete?: boolean | SoftDeleteOptions
  versioned?: boolean | VersionedOptions
  audit?: boolean | AuditOptions
  /**
   * Multi-tenancy (2.10.0): every document belongs to the tenant of the user who created it, and every read and write sees the documents
   * of the caller's tenant only. Built like `owner`, which it combines with.
   */
  tenant?: TenantOptions
  /** Full-text search (2.10.0): a managed text index and `q` on reads; a list of fields or `{ fields, language }`. */
  search?: SearchOptions | readonly string[]
  /**
   * Drafts (2.11.0): readers get the published state, edits of a published document go to a working copy until `publish`; new documents
   * are drafts. `true` or `{ readers }` (who reads the working copies with `drafts=true`, default the `update` access rule).
   */
  drafts?: boolean | DraftsOptions
  /**
   * Embeddings (3.2.0): a vector field kept in sync with text fields through the job queue (`collections/embedding.ts`):
   * `{ from: ['title', 'body'], dimensions: 1536, embed: texts => vectors }`.
   */
  embedding?: EmbeddingOptions
  /** Fields clients cannot write (server code and before-hooks can); a replace keeps their stored values. */
  protectedFields?: readonly string[]
}

export interface ResolvedBehaviours {
  timestamps?: { createdAt: string, updatedAt: string, createdBy?: string, updatedBy?: string, preserveOnInsert?: boolean, preserveOnUpdate?: boolean }
  owner?: { field: string, read: 'own' | 'all' | ReadScope, adminBypass: boolean, preserveOnInsert?: boolean }
  softDelete?: { field: string, purgeAfterDays?: number }
  versioned?: { mode: 'counter' | 'timestamp', field: string, required: boolean }
  audit?: { retentionDays: number }
  tenant?: { field: string, of: TenantOf, adminBypass: boolean }
  search?: { fields: Record<string, number>, language?: string }
  drafts?: ResolvedDrafts
  embedding?: ResolvedEmbedding
  protectedFields: string[]
}

export const BehaviourDefaults = {
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  createdBy: 'createdBy',
  updatedBy: 'updatedBy',
  owner: 'owner',
  deletedAt: 'deletedAt',
  version: '_v',
  auditRetentionDays: 365,
  tenant: 'tenant',
} as const

const optionKeys: Record<Exclude<keyof BehaviourFlags, 'protectedFields' | 'search' | 'embedding'>, readonly string[]> = {
  timestamps: ['createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'preserveOnInsert', 'preserveOnUpdate'],
  owner: ['field', 'read', 'adminBypass', 'preserveOnInsert'],
  softDelete: ['field', 'purgeAfterDays'],
  versioned: ['mode', 'field', 'required'],
  audit: ['retentionDays'],
  tenant: ['field', 'of', 'adminBypass'],
  drafts: ['readers'],
}

/** Checks a field path: segments without `$` or empty parts, never `_id`. */
export function checkFieldPath(path: unknown, what: string): string {
  if (typeof path !== 'string' || path.trim() === '' || path !== path.trim()) {
    throw new Error(`${what} must be a field name or a dot path: ${String(path)}`)
  }
  const segments = path.split('.')
  if (segments.some(segment => segment === '' || segment.startsWith('$'))) {
    throw new Error(`${what} must be a field name or a dot path without empty parts or "$": ${path}`)
  }
  if (segments[0] === '_id') {
    throw new Error(`${what} cannot be _id or a field of it: ${path}`)
  }
  return path
}

function options<T extends object>(flag: boolean | T | undefined, name: keyof typeof optionKeys): T | undefined {
  if (flag === undefined || flag === false) {
    return undefined
  }
  if (flag === true) {
    return {} as T
  }
  if (typeof flag !== 'object' || flag === null || Array.isArray(flag)) {
    throw new Error(`${name} must be true, false or an options object`)
  }
  const unknown = Object.keys(flag).filter(key => !optionKeys[name].includes(key))
  if (unknown.length > 0) {
    throw new Error(`${name} has unknown options ${unknown.join(', ')} (known: ${optionKeys[name].join(', ')})`)
  }
  return flag
}

function field(value: FieldOption | undefined, fallback: string, what: string): string {
  return value === undefined || value === true ? fallback : checkFieldPath(value, what)
}

function positiveNumber(value: unknown, what: string): number | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${what} must be a positive number: ${String(value)}`)
  }
  return value
}

/** Resolves and checks the behaviour flags of a declaration: defaults, paths, combinations. */
export function resolveBehaviours(flags: BehaviourFlags): ResolvedBehaviours {
  const resolved: ResolvedBehaviours = { protectedFields: [] }
  const timestamps = options<TimestampsOptions>(flags.timestamps, 'timestamps')
  if (timestamps !== undefined) {
    resolved.timestamps = {
      createdAt: field(timestamps.createdAt, BehaviourDefaults.createdAt, 'timestamps.createdAt'),
      updatedAt: field(timestamps.updatedAt, BehaviourDefaults.updatedAt, 'timestamps.updatedAt'),
      ...(timestamps.createdBy !== undefined ? { createdBy: field(timestamps.createdBy, BehaviourDefaults.createdBy, 'timestamps.createdBy') } : {}),
      ...(timestamps.updatedBy !== undefined ? { updatedBy: field(timestamps.updatedBy, BehaviourDefaults.updatedBy, 'timestamps.updatedBy') } : {}),
    }
    for (const flag of ['preserveOnInsert', 'preserveOnUpdate'] as const) {
      if (timestamps[flag] !== undefined) {
        if (typeof timestamps[flag] !== 'boolean') {
          throw new TypeError(`timestamps.${flag} must be true or false`)
        }
        if (timestamps[flag]) {
          resolved.timestamps[flag] = true
        }
      }
    }
  }
  const owner = options<OwnerOptions>(flags.owner, 'owner')
  if (owner !== undefined) {
    const read = owner.read ?? 'own'
    if (read !== 'own' && read !== 'all' && typeof read !== 'function') {
      throw new Error(`owner.read must be 'own', 'all' or a function: ${String(read)}`)
    }
    if (owner.adminBypass !== undefined && typeof owner.adminBypass !== 'boolean') {
      throw new Error('owner.adminBypass must be true or false')
    }
    resolved.owner = {
      field: owner.field !== undefined ? checkFieldPath(owner.field, 'owner.field') : resolved.timestamps?.createdBy ?? BehaviourDefaults.owner,
      read,
      adminBypass: owner.adminBypass ?? true,
    }
    if (owner.preserveOnInsert !== undefined) {
      if (typeof owner.preserveOnInsert !== 'boolean') {
        throw new TypeError('owner.preserveOnInsert must be true or false')
      }
      if (owner.preserveOnInsert) {
        resolved.owner.preserveOnInsert = true
      }
    }
  }
  const softDelete = options<SoftDeleteOptions>(flags.softDelete, 'softDelete')
  if (softDelete !== undefined) {
    const purgeAfterDays = positiveNumber(softDelete.purgeAfterDays, 'softDelete.purgeAfterDays')
    resolved.softDelete = {
      field: softDelete.field !== undefined ? checkFieldPath(softDelete.field, 'softDelete.field') : BehaviourDefaults.deletedAt,
      ...(purgeAfterDays !== undefined ? { purgeAfterDays } : {}),
    }
  }
  const versioned = options<VersionedOptions>(flags.versioned, 'versioned')
  if (versioned !== undefined) {
    const mode = versioned.mode ?? 'counter'
    if (mode !== 'counter' && mode !== 'timestamp') {
      throw new Error(`versioned.mode must be 'counter' or 'timestamp': ${String(mode)}`)
    }
    if (versioned.required !== undefined && typeof versioned.required !== 'boolean') {
      throw new Error('versioned.required must be true or false')
    }
    if (mode === 'timestamp') {
      if (resolved.timestamps === undefined) {
        throw new Error('versioned with mode \'timestamp\' uses the updatedAt field of timestamps: set timestamps too')
      }
      if (versioned.field !== undefined) {
        throw new Error('versioned.field is for mode \'counter\'; mode \'timestamp\' uses the updatedAt field of timestamps')
      }
    }
    resolved.versioned = {
      mode,
      field: mode === 'timestamp' ? resolved.timestamps!.updatedAt : versioned.field !== undefined ? checkFieldPath(versioned.field, 'versioned.field') : BehaviourDefaults.version,
      required: versioned.required ?? false,
    }
  }
  const audit = options<AuditOptions>(flags.audit, 'audit')
  if (audit !== undefined) {
    resolved.audit = { retentionDays: positiveNumber(audit.retentionDays, 'audit.retentionDays') ?? BehaviourDefaults.auditRetentionDays }
  }
  if (flags.tenant !== undefined) {
    const tenant = options<TenantOptions>(flags.tenant as TenantOptions | boolean, 'tenant')
    if (tenant === undefined || typeof tenant.of !== 'function') {
      throw new TypeError('tenant needs a function of: the tenant of the user of a request')
    }
    if (tenant.adminBypass !== undefined && typeof tenant.adminBypass !== 'boolean') {
      throw new TypeError('tenant.adminBypass must be true or false')
    }
    resolved.tenant = {
      field: tenant.field !== undefined ? checkFieldPath(tenant.field, 'tenant.field') : BehaviourDefaults.tenant,
      of: tenant.of,
      adminBypass: tenant.adminBypass ?? true,
    }
  }
  if (flags.search !== undefined) {
    resolved.search = resolveSearch(flags.search)
  }
  const drafts = resolveDrafts(flags.drafts)
  if (drafts !== undefined) {
    resolved.drafts = drafts
  }
  const embedding = resolveEmbedding(flags.embedding, checkFieldPath)
  if (embedding !== undefined) {
    const unknown = Object.keys(flags.embedding!).filter(key => !['from', 'field', 'dimensions', 'embed', 'batchSize', 'readable'].includes(key))
    if (unknown.length > 0) {
      throw new Error(`embedding has unknown options ${unknown.join(', ')} (known: from, field, dimensions, embed, batchSize, readable)`)
    }
    resolved.embedding = embedding
  }
  if (flags.protectedFields !== undefined) {
    if (!Array.isArray(flags.protectedFields)) {
      throw new TypeError('protectedFields must be a list of field names')
    }
    resolved.protectedFields = flags.protectedFields.map(path => checkFieldPath(path, 'a protected field'))
  }
  checkOverlaps(resolved)
  return resolved
}

function resolveSearch(search: unknown): { fields: Record<string, number>, language?: string } {
  const options = (Array.isArray(search) ? { fields: search } : search) as SearchOptions
  if (options === null || typeof options !== 'object') {
    throw new TypeError('search must be a list of fields or { fields, language }')
  }
  const unknown = Object.keys(options).filter(key => key !== 'fields' && key !== 'language')
  if (unknown.length > 0) {
    throw new Error(`search has unknown options ${unknown.join(', ')} (known: fields, language)`)
  }
  const entries: Array<[string, unknown]> = Array.isArray(options.fields)
    ? (options.fields as readonly string[]).map(field => [field, 1])
    : options.fields !== null && typeof options.fields === 'object' ? Object.entries(options.fields) : []
  if (entries.length === 0) {
    throw new Error('search needs at least one field')
  }
  const fields = Object.fromEntries(entries.map(([field, weight]) => {
    checkFieldPath(field, 'a field of search')
    if (typeof weight !== 'number' || !Number.isInteger(weight) || weight < 1 || weight > 99_999) {
      throw new Error(`the weight of the search field ${field} must be a whole number from 1 to 99999`)
    }
    return [field, weight]
  }))
  if (options.language !== undefined && (typeof options.language !== 'string' || options.language.trim() === '')) {
    throw new Error('search.language must be a language name of MongoDB (e.g. english, german, none)')
  }
  return { fields, ...(options.language !== undefined ? { language: options.language } : {}) }
}

/** The paths of the fields of `timestamps`. */
export function timestampPaths(timestamps: NonNullable<ResolvedBehaviours['timestamps']>): string[] {
  return [timestamps.createdAt, timestamps.updatedAt, timestamps.createdBy, timestamps.updatedBy].filter((path): path is string => path !== undefined)
}

/** Whether a write was sent by an administrator: itself, or acting for a user (`actedBy`, 2.7.0). */
export function byAdministrator(event: { isAdmin?: boolean, actedBy?: unknown }): boolean {
  return event.isAdmin === true || event.actedBy !== undefined
}

/** Whether an insert keeps the sent values of the timestamps (`preserveOnInsert`, sent by an administrator or for one acting for a user). */
export function preservesOnInsert(timestamps: NonNullable<ResolvedBehaviours['timestamps']> | undefined, event: { isAdmin?: boolean, actedBy?: unknown }): boolean {
  return timestamps?.preserveOnInsert === true && byAdministrator(event)
}

/**
 * Whether an update or replace keeps the sent change fields: the collection allows it (`preserveOnUpdate`), the request asks for it
 * (`keepTimestamps`, 2.8.0) and an administrator sent it (also acting for a user).
 */
export function preservesOnUpdate(timestamps: NonNullable<ResolvedBehaviours['timestamps']> | undefined, event: { isAdmin?: boolean, actedBy?: unknown, keepTimestamps?: boolean }): boolean {
  return timestamps?.preserveOnUpdate === true && event.keepTimestamps === true && byAdministrator(event)
}

/** The paths of the change fields of `timestamps` (`updatedAt`, `updatedBy`). */
export function changePaths(timestamps: NonNullable<ResolvedBehaviours['timestamps']>): string[] {
  return [timestamps.updatedAt, timestamps.updatedBy].filter((path): path is string => path !== undefined)
}

/** Whether an insert keeps the sent owner (`owner.preserveOnInsert`, sent by an administrator or for one acting for a user). */
export function preservesOwnerOnInsert(owner: ResolvedBehaviours['owner'], event: { isAdmin?: boolean, actedBy?: unknown }): boolean {
  return owner?.preserveOnInsert === true && byAdministrator(event)
}

/** The fields the behaviours write, with the behaviour that writes them (the version of mode `timestamp` is the updatedAt field). */
export function systemFields(behaviours: ResolvedBehaviours): Array<{ path: string, by: string }> {
  const fields: Array<{ path: string, by: string }> = []
  const { timestamps, owner, softDelete, versioned, tenant } = behaviours
  if (timestamps !== undefined) {
    for (const key of ['createdAt', 'updatedAt', 'createdBy', 'updatedBy'] as const) {
      const path = timestamps[key]
      if (path !== undefined) {
        fields.push({ path, by: `timestamps.${key}` })
      }
    }
  }
  if (owner !== undefined && owner.field !== timestamps?.createdBy) {
    fields.push({ path: owner.field, by: 'owner.field' })
  }
  if (softDelete !== undefined) {
    fields.push({ path: softDelete.field, by: 'softDelete.field' })
  }
  if (versioned !== undefined && versioned.mode === 'counter') {
    fields.push({ path: versioned.field, by: 'versioned.field' })
  }
  if (tenant !== undefined) {
    fields.push({ path: tenant.field, by: 'tenant.field' })
  }
  if (behaviours.drafts !== undefined) {
    for (const [key, path] of Object.entries(DraftFields)) {
      fields.push({ path, by: `drafts.${key}` })
    }
  }
  if (behaviours.embedding !== undefined) {
    fields.push({ path: behaviours.embedding.field, by: 'embedding.field' }, { path: behaviours.embedding.hashField, by: 'embedding.hash' })
  }
  return fields
}

function related(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)
}

/** Two behaviours on one field, a field inside another one, or a protected field that is a system field anyway. */
function checkOverlaps(behaviours: ResolvedBehaviours): void {
  const fields = systemFields(behaviours)
  for (const [index, first] of fields.entries()) {
    for (const second of fields.slice(index + 1)) {
      if (related(first.path, second.path)) {
        throw new Error(`${first.by} (${first.path}) and ${second.by} (${second.path}) write the same field; give one of them another name`)
      }
    }
  }
  for (const path of behaviours.protectedFields) {
    const system = fields.find(entry => related(entry.path, path))
    if (system !== undefined) {
      throw new Error(`the protected field ${path} overlaps ${system.by} (${system.path}); fields of behaviours are protected anyway`)
    }
  }
}

/** The fields of a JSON schema (properties, nested), as dot paths. */
function schemaPaths(jsonSchema: unknown, prefix = ''): string[] {
  const properties = (jsonSchema as { properties?: Record<string, unknown> } | undefined)?.properties
  if (properties === undefined || properties === null || typeof properties !== 'object') {
    return []
  }
  return Object.entries(properties).flatMap(([name, child]) => {
    const path = prefix === '' ? name : `${prefix}.${name}`
    return [path, ...schemaPaths(child, path)]
  })
}

/**
 * A field that the schema declares and a behaviour writes: the schema would refuse or strip the value of the server, so the field has
 * to go from the schema. Answers the message, undefined when there is no clash.
 */
export function schemaClash(behaviours: ResolvedBehaviours, jsonSchema: unknown): string | undefined {
  const fields = systemFields(behaviours)
  const declared = new Set(schemaPaths(jsonSchema))
  const clash = fields.find(entry => declared.has(entry.path))
  if (clash !== undefined) {
    return `the schema declares ${clash.path}, which ${clash.by} writes: remove it from the schema, the document type gets it from the behaviour`
  }
  // an object of the schema that a behaviour writes into exists on every document: required fields in it would refuse every write
  for (const { path, by } of fields) {
    const segments = path.split('.')
    for (let length = 1; length < segments.length; length++) {
      const parent = segments.slice(0, length).join('.')
      const required = (schemaNodeAt(jsonSchema, parent) as { required?: unknown } | undefined)?.required
      if (Array.isArray(required) && required.length > 0) {
        return `the schema object ${parent} has required fields (${required.join(', ')}), but ${by} writes ${path} into it, so it exists on every document: make its fields optional, or let the behaviour write elsewhere`
      }
    }
  }
  return undefined
}

/** The schema of a field of a JSON schema by dot path (through `properties`). */
function schemaNodeAt(jsonSchema: unknown, path: string): unknown {
  let current = jsonSchema
  for (const segment of path.split('.')) {
    const properties = (current as { properties?: Record<string, unknown> } | undefined)?.properties
    if (properties === undefined || properties === null || typeof properties !== 'object' || !(segment in properties)) {
      return undefined
    }
    current = properties[segment]
  }
  return current
}

// ----- types -----

type NameOf<O, K extends string, D extends string> = O extends Record<K, infer V> ? (V extends string ? V : D) : D
type OptionalNameOf<O, K extends string, D extends string> = O extends Record<K, infer V> ? (V extends string ? V : V extends true ? D : never) : never
type Enabled<F> = F extends true ? Record<never, never> : F extends object ? F : never

/** `{ a: { b: V } }` for the path `a.b`. */
type AtPath<P extends string, V> = P extends `${infer Head}.${infer Rest}` ? { [K in Head]: AtPath<Rest, V> } : { [K in P]: V }
/** `{ a: { b?: V } }` for the path `a.b`. */
type AtOptionalPath<P extends string, V> = P extends `${infer Head}.${infer Rest}` ? { [K in Head]: AtOptionalPath<Rest, V> } : { [K in P]?: V }

type TimestampFields<F> = [Enabled<F>] extends [never]
  ? unknown
  : AtPath<NameOf<Enabled<F>, 'createdAt', 'createdAt'>, Date>
    & AtPath<NameOf<Enabled<F>, 'updatedAt', 'updatedAt'>, Date>
    & ([OptionalNameOf<Enabled<F>, 'createdBy', 'createdBy'>] extends [never] ? unknown : AtPath<OptionalNameOf<Enabled<F>, 'createdBy', 'createdBy'>, string>)
    & ([OptionalNameOf<Enabled<F>, 'updatedBy', 'updatedBy'>] extends [never] ? unknown : AtPath<OptionalNameOf<Enabled<F>, 'updatedBy', 'updatedBy'>, string>)

type OwnerField<F, T> = [Enabled<F>] extends [never]
  ? unknown
  : Enabled<F> extends { field: infer P extends string }
    ? AtPath<P, string>
    : [OptionalNameOf<Enabled<T>, 'createdBy', 'createdBy'>] extends [never] ? AtPath<'owner', string> : unknown

type TenantField<F> = F extends object ? AtPath<NameOf<F, 'field', 'tenant'>, string> : unknown

type SoftDeleteField<F> = [Enabled<F>] extends [never] ? unknown : AtOptionalPath<NameOf<Enabled<F>, 'field', 'deletedAt'>, Date>

type DraftsFields<F> = [Enabled<F>] extends [never] ? unknown : { _status: 'draft' | 'published', publishedAt?: Date, publishedBy?: string }

type VersionField<F> = [Enabled<F>] extends [never]
  ? unknown
  : Enabled<F> extends { mode: 'timestamp' } ? unknown : AtPath<NameOf<Enabled<F>, 'field', '_v'>, number>

/** The fields the behaviours of a declaration add to its documents (`unknown` without behaviours). */
export type SystemFields<D> = D extends BehaviourFlags
  ? TimestampFields<D['timestamps']> & OwnerField<D['owner'], D['timestamps']> & SoftDeleteField<D['softDelete']> & VersionField<D['versioned']> & TenantField<D['tenant']> & DraftsFields<D['drafts']>
  : unknown

/** Objects merged and shown as one type (also nested), other values as they are. */
export type Merge<T> = T extends Date | ((...args: never[]) => unknown) | readonly unknown[] | { _bsontype: unknown } ? T : T extends object ? { [K in keyof T]: Merge<T[K]> } : T

/** Every field optional, also nested. */
export type DeepPartial<T> = T extends Date | readonly unknown[] | { _bsontype: unknown } ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T
