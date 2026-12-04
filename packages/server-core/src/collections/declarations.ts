import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { Document, ObjectId } from 'mongodb'
import { Double, Int32, Long } from 'mongodb'
import { isPlainObject } from '../bson/request'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import type { MongocampFeature } from '../features'
import type { ValidationIssue } from '../http/errors'
import { MongocampError } from '../http/errors'
import type { BehaviourFlags, DeepPartial, Merge, ResolvedBehaviours, SystemFields } from './behaviours'
import { resolveBehaviours, schemaClash, systemFields } from './behaviours'
import type { IndexSyncResult } from './index-sync'
import { syncIndexes } from './index-sync'
import type { IndexDeclaration, ResolvedIndex } from './indexes'
import { resolveIndexes } from './indexes'
import type { RefDeclaration, ResolvedRef } from './refs'
import { resolveRefs } from './refs'
import { validatorOf } from './mongo-jsonschema'
import { guardedPaths, registerGuard } from './protect'
import { ensureAuditIndexes, registerAudit } from './audit'
import { registerOwner } from './owner'
import { registerTenant } from './tenant'
import type { AnyViewDefinition, ResolvedView } from './views'
import { resolveViews } from './views'
import type { AccessRules, FieldRule, ResolvedAccess, ResolvedFieldRule } from './access'
import { registerAccess, resolveAccess, resolveFieldRules } from './access'
import { registerSoftDelete, syncPurgeIndex } from './soft-delete'
import { registerDrafts } from './drafts'
import { registerFileRefs } from './file-refs'
import type { DeclarationHooks } from './hooks'
import { registerDeclarationHooks } from './hooks'
import { registerEmbedding } from './embedding'
import { registerTimestamps } from './timestamps'
import { registerVersionCapture, registerVersioned } from './versioned'
import { checkName, CollectionSeparator, databaseOf, parseCollectionName } from './names'
import type { ValidatorSyncResult } from './validator-sync'
import { syncValidator } from './validator-sync'

/**
 * Declared collections (2.3.0): a collection with a schema of any Standard Schema library (Zod 4, Valibot, ArkType, ...). One declaration
 * gives the TypeScript type of its documents, the validation of the documents written through the API and the validator of MongoDB
 * (`validation`). A host registers its declarations with `server.use(collections([...]))`; the Nuxt module does that for the files in
 * `server/mongocamp/`.
 *
 *   export default defineMongocampCollection({
 *     name: 'orders',
 *     schema: z.object({ customer: z.string(), qty: z.int().min(1) }),
 *   })
 */

/**
 * What a declaration does with documents that do not match its schema: `off` nothing, `warn` logs them but writes them (and the validator
 * of MongoDB only warns), `error` refuses them (400, and MongoDB refuses them from every other client too).
 */
export type ValidationMode = 'off' | 'warn' | 'error'

/** 3.0.0: `error` (2.x: `warn`); `validation: 'warn'` in a declaration keeps the 2.x behaviour. */
export const DefaultValidationMode: ValidationMode = 'error'

/** How many stored documents the start-time check of the 3.0 default looks at per collection. */
export const ValidationSampleSize = 200

/**
 * 3.0.0: a declaration without `validation` refuses invalid documents now. At the start, a sample of the stored documents is validated and
 * a warning names the collections that hold invalid ones, so an upgrade does not fail silently on the next write of such a document.
 */
async function reportInvalidDocuments(context: MongocampContext, entry: DeclaredCollection): Promise<number> {
  if (entry.validation !== 'error' || entry.definition.validation !== undefined) {
    return 0
  }
  try {
    const sample = await context.database.db(entry.databaseName).collection(entry.definition.name).aggregate([{ $sample: { size: ValidationSampleSize } }]).toArray()
    let invalid = 0
    for (const document of sample) {
      if ((await validateDocument(entry, document)).issues !== undefined) {
        invalid += 1
      }
    }
    if (invalid > 0) {
      context.logger.warn(`[mongocamp] ${invalid} of ${sample.length} sampled documents of ${entry.databaseName}:${entry.definition.name} do not match its schema. Since 3.0 a declaration without validation refuses invalid documents (validation: 'error'); writes of these documents answer 400. Set validation: 'warn' to keep the 2.x behaviour.`)
    }
    return invalid
  }
  catch {
    return 0
  }
}

/**
 * A declared collection. Behaviours (2.3.0) are flags of the same object: `timestamps`, `owner`, `softDelete`, `versioned`, `audit`,
 * `protectedFields` (see `BehaviourFlags`).
 */
export interface MongocampCollectionDefinition<S extends StandardSchemaV1 = StandardSchemaV1> extends BehaviourFlags {
  /** The name of the collection, without database. */
  name: string
  /** The database of the collection, the default database of the server when omitted. */
  database?: string
  /** The schema of the documents as they are stored, with the values of the driver (`ObjectId`, `Date`, ...). */
  schema: S
  /** Default `warn`. */
  validation?: ValidationMode
  /** A `$jsonSchema` validator for MongoDB that replaces the one converted from the schema (for schemas without JSON Schema form). */
  validator?: Document | undefined
  /** Indexes (2.4.0): `'status'`, `'-createdAt'`, `['a', '-b']` or `{ fields, unique, ... }`; synced at the start (own indexes only). */
  indexes?: readonly IndexDeclaration[]
  /** References (2.4.0): field → target collection (`'customers'`, `'db:customers'`), for `expand` on reads. */
  refs?: Readonly<Record<string, RefDeclaration>>
  /** Access rules (2.10.0): who reads, creates, updates and deletes which documents, on top of the grants (see `AccessRules`). */
  access?: AccessRules
  /** Field rules (2.10.0): `{ salary: { read: ['hr'], write: ['hr'] } }` hides a field from, or refuses writes of it by, other callers. */
  fields?: Readonly<Record<string, FieldRule>>
  /** Views (2.10.0): named, read-only aggregations with typed parameters (`defineMongocampView`), `POST …/views/{name}`. */
  views?: Readonly<Record<string, AnyViewDefinition>>
  /** File references (2.11.0): a write is refused (400) when a referenced file of a bucket does not exist. */
  validateRefs?: boolean
  /**
   * 3.2.0: refuse field names that start with `$` (any depth) or contain `.` (top level) with 400; wins over
   * `DOCUMENTS_CHECK_FIELD_NAMES` (default on), `false` for a collection that really stores such names.
   */
  checkFieldNames?: boolean
  /**
   * Before-hooks of this collection (3.0.0), typed by the schema: `beforeInsert`, `beforeReplace`, `beforeUpdate`, `beforeDelete`,
   * `beforeRead` (see `DeclarationHooks`).
   */
  hooks?: object
  /** Where the declaration comes from (a file), for the messages; set by the Nuxt module. */
  source?: string
}

/** The document a hook of a declaration sees: the input of the schema, with an optional `_id` (3.0.0). */
export type HookDocument<S extends StandardSchemaV1> = Merge<StandardSchemaV1.InferInput<S> & IdInput<StandardSchemaV1.InferInput<S>>>

/**
 * 3.0.0: the `_id` of a document without the `_id: z.instanceof(ObjectId).optional()` boilerplate: an `ObjectId` in documents that were
 * read, optional in the input. A schema that declares `_id` (a text id, or the old boilerplate) wins.
 */
export type IdField<Shape> = '_id' extends keyof Shape ? unknown : { _id: ObjectId }
export type IdInput<Shape> = '_id' extends keyof Shape ? unknown : { _id?: ObjectId }

/** The type of the documents of a declaration, with `_id` (3.0.0) and the fields of its behaviours: `InferDocument<typeof orders>`. */
export type InferDocument<D extends MongocampCollectionDefinition> = unknown extends SystemFields<D>
  ? Merge<StandardSchemaV1.InferOutput<D['schema']> & IdField<StandardSchemaV1.InferOutput<D['schema']>>>
  : Merge<StandardSchemaV1.InferOutput<D['schema']> & IdField<StandardSchemaV1.InferOutput<D['schema']>> & SystemFields<D>>

/**
 * The input type of the documents of a declaration (before defaults and transforms of the schema). The fields of behaviours are optional:
 * the server writes them and ignores what a client sends, so a document that was read can be sent back as it is. `_id` is optional.
 */
export type InferDocumentInput<D extends MongocampCollectionDefinition> = unknown extends SystemFields<D>
  ? Merge<StandardSchemaV1.InferInput<D['schema']> & IdInput<StandardSchemaV1.InferInput<D['schema']>>>
  : Merge<StandardSchemaV1.InferInput<D['schema']> & IdInput<StandardSchemaV1.InferInput<D['schema']>> & DeepPartial<SystemFields<D>>>

const validationModes: readonly ValidationMode[] = ['off', 'warn', 'error']

function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  const props = (value as { '~standard'?: { version?: unknown, validate?: unknown } } | null)?.['~standard']
  return props !== undefined && props.version === 1 && typeof props.validate === 'function'
}

/** Declares a collection; checks the declaration and keeps the types of its schema and its behaviours for `InferDocument`. */
export function defineMongocampCollection<S extends StandardSchemaV1, const D extends MongocampCollectionDefinition<S>>(definition: D & { schema: S, hooks?: DeclarationHooks<HookDocument<S>> }): D {
  const where = definition.source !== undefined ? ` (${definition.source})` : ''
  if (typeof definition.name !== 'string' || definition.name.trim() === '' || definition.name.includes(CollectionSeparator)) {
    throw new Error(`the declared collection needs a name without "${CollectionSeparator}"${where}: ${String(definition.name)}`)
  }
  if (!isStandardSchema(definition.schema)) {
    throw new Error(`the schema of the declared collection ${definition.name} is no Standard Schema (Zod 4, Valibot, ArkType, ...)${where}`)
  }
  if (definition.validation !== undefined && !validationModes.includes(definition.validation)) {
    throw new Error(`the validation of the declared collection ${definition.name} must be one of ${validationModes.join(', ')}${where}: ${String(definition.validation)}`)
  }
  const behaviours = behavioursOf(definition)
  indexesOf(definition, behaviours)
  refsOf(definition, behaviours)
  accessOf(definition)
  fieldRulesOf(definition)
  viewsOf(definition)
  return definition
}

/** The resolved views of a declaration (2.10.0), empty without; errors name the collection and the source. */
export function viewsOf(definition: MongocampCollectionDefinition): ResolvedView[] {
  try {
    return resolveViews(definition.views)
  }
  catch (error) {
    const where = definition.source !== undefined ? ` (${definition.source})` : ''
    throw new Error(`the declared collection ${definition.name}: ${error instanceof Error ? error.message : String(error)}${where}`, { cause: error })
  }
}

/** The resolved field rules of a declaration (2.10.0), empty without; errors name the collection and the source. */
export function fieldRulesOf(definition: MongocampCollectionDefinition): ResolvedFieldRule[] {
  try {
    return resolveFieldRules(definition.fields)
  }
  catch (error) {
    const where = definition.source !== undefined ? ` (${definition.source})` : ''
    throw new Error(`the declared collection ${definition.name}: ${error instanceof Error ? error.message : String(error)}${where}`, { cause: error })
  }
}

/** The resolved access rules of a declaration (2.10.0), undefined without; errors name the collection and the source. */
export function accessOf(definition: MongocampCollectionDefinition): ResolvedAccess | undefined {
  try {
    return resolveAccess(definition.access)
  }
  catch (error) {
    const where = definition.source !== undefined ? ` (${definition.source})` : ''
    throw new Error(`the declared collection ${definition.name}: ${error instanceof Error ? error.message : String(error)}${where}`, { cause: error })
  }
}

/** The resolved behaviours of a declaration; a wrong flag or a schema field that a behaviour writes is an error naming the collection. */
export function behavioursOf(definition: MongocampCollectionDefinition): ResolvedBehaviours {
  const where = definition.source !== undefined ? ` (${definition.source})` : ''
  try {
    const behaviours = resolveBehaviours(definition)
    if (systemFields(behaviours).length > 0) {
      const clash = schemaClash(behaviours, validatorOf({ ...definition, validator: undefined }, { systemFields: false }).jsonSchema)
      if (clash !== undefined) {
        throw new Error(clash)
      }
    }
    return behaviours
  }
  catch (error) {
    throw new Error(`the declared collection ${definition.name}: ${error instanceof Error ? error.message : String(error)}${where}`, { cause: error })
  }
}

/** A registered declaration with its database resolved. */
/** The resolved indexes of a declaration (declared ones and the ones of its behaviours); errors name the collection and the source. */
export function indexesOf(definition: MongocampCollectionDefinition, behaviours: ResolvedBehaviours = behavioursOf(definition)): ResolvedIndex[] {
  try {
    return resolveIndexes(definition.indexes, behaviours)
  }
  catch (error) {
    const where = definition.source !== undefined ? ` (${definition.source})` : ''
    throw new Error(`the declared collection ${definition.name}: ${error instanceof Error ? error.message : String(error)}${where}`, { cause: error })
  }
}

/** The resolved references of a declaration; errors name the collection and the source. */
export function refsOf(definition: MongocampCollectionDefinition, behaviours: ResolvedBehaviours = behavioursOf(definition)): ResolvedRef[] {
  if (definition.refs === undefined) {
    return []
  }
  try {
    return resolveRefs(definition.refs, behaviours, validatorOf({ ...definition, validator: undefined }, { systemFields: false }).jsonSchema)
  }
  catch (error) {
    const where = definition.source !== undefined ? ` (${definition.source})` : ''
    throw new Error(`the declared collection ${definition.name}: ${error instanceof Error ? error.message : String(error)}${where}`, { cause: error })
  }
}

export interface DeclaredCollection {
  definition: MongocampCollectionDefinition
  databaseName: string
  validation: ValidationMode
  /** The behaviours of the declaration with their defaults (2.3.0). */
  behaviours: ResolvedBehaviours
  /** The indexes of the declaration and its behaviours (2.4.0); empty when there are none. */
  indexes: ResolvedIndex[]
  /** The references of the declaration (2.4.0); empty when there are none. */
  refs: ResolvedRef[]
  /** The access rules (2.10.0); undefined when the declaration has none. */
  access?: ResolvedAccess
  /** The field rules (2.10.0); undefined when the declaration has none. */
  fieldRules?: ResolvedFieldRule[]
  /** The views (2.10.0); undefined when the declaration has none. */
  views?: ResolvedView[]
  /** What the start did with the indexes (2.4.0). */
  indexSync?: IndexSyncResult
  /** What the start did with the validator of MongoDB (`collections()` feature). */
  sync?: ValidatorSyncResult
}

/** A reference of a declared collection to another one (2.6.0, `referencedBy` of the declaration answer). */
export interface ReferenceTo {
  collection: string
  database: string
  field: string
  many: boolean
}

/** The declarations of a server by database and collection; `context.collections`. */
export class CollectionRegistry {
  private readonly entries = new Map<string, DeclaredCollection>()

  private static key(databaseName: string, name: string): string {
    return `${databaseName}${CollectionSeparator}${name}`
  }

  /** The declaration of a collection, by its database and name. */
  find(databaseName: string, name: string): DeclaredCollection | undefined {
    return this.entries.get(CollectionRegistry.key(databaseName, name))
  }

  /** The declaration of a collection as the routes name it (`orders`, `otherdb:orders`). */
  resolve(context: Pick<MongocampContext, 'database'>, collection: string): DeclaredCollection | undefined {
    if (this.entries.size === 0) {
      return undefined
    }
    const name = parseCollectionName(collection)
    return this.find(databaseOf(context.database, name).databaseName, name.name)
  }

  /** The fields of the declared refs of a collection (2.6.0: a Lucene term with an id matches their `ObjectId`); empty without a declaration. */
  refFields(context: Pick<MongocampContext, 'database'>, collection: string): string[] {
    return this.resolve(context, collection)?.refs.map(ref => ref.field) ?? []
  }

  /**
   * The references of the declared collections to a declaration (2.6.0, `referencedBy` of its answer), from the registry (no database
   * read). `collection` is the name as the routes take it (`database:name` when the declaration names its database).
   */
  referencesTo(context: Pick<MongocampContext, 'database'>, target: DeclaredCollection): ReferenceTo[] {
    return this.all().flatMap(entry => entry.refs
      .filter(ref => this.resolve(context, ref.collection) === target)
      .map(ref => ({
        collection: entry.definition.database !== undefined ? `${entry.definition.database}${CollectionSeparator}${entry.definition.name}` : entry.definition.name,
        database: entry.databaseName,
        field: ref.field,
        many: ref.many ?? false,
      })))
  }

  get size(): number {
    return this.entries.size
  }

  all(): DeclaredCollection[] {
    return [...this.entries.values()]
  }

  /** Adds declarations, all or none (a collection that is declared twice is an error); the returned function removes them. */
  add(declared: DeclaredCollection[]): () => void {
    const keys = new Set<string>()
    for (const entry of declared) {
      const key = CollectionRegistry.key(entry.databaseName, entry.definition.name)
      const existing = this.entries.get(key) ?? (keys.has(key) ? declared.find(other => CollectionRegistry.key(other.databaseName, other.definition.name) === key) : undefined)
      if (existing !== undefined) {
        const sources = [existing.definition.source, entry.definition.source].map(source => source ?? 'unknown source').join(' and ')
        throw new Error(`the collection ${key} is declared twice (${sources})`)
      }
      keys.add(key)
    }
    for (const entry of declared) {
      this.entries.set(CollectionRegistry.key(entry.databaseName, entry.definition.name), entry)
    }
    return () => {
      for (const key of keys) {
        this.entries.delete(key)
      }
    }
  }
}

/** Resolves the database of declarations and checks their names against the rules of the server (reserved names, length, ...). */
export function declare(context: Pick<MongocampContext, 'database' | 'config'>, definitions: MongocampCollectionDefinition[]): DeclaredCollection[] {
  const systemPrefix = context.config.string(ConfigKeys.AuthPrefix)
  return definitions.map((definition) => {
    defineMongocampCollection(definition)
    try {
      checkName(definition.name, systemPrefix, `the name of the declared collection ${definition.name}`)
    }
    catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}${definition.source !== undefined ? ` (${definition.source})` : ''}`, { cause: error })
    }
    const behaviours = behavioursOf(definition)
    const access = accessOf(definition)
    const fieldRules = fieldRulesOf(definition)
    const views = viewsOf(definition)
    return {
      definition,
      databaseName: databaseOf(context.database, { database: definition.database, name: definition.name }).databaseName,
      validation: definition.validation ?? DefaultValidationMode,
      behaviours,
      indexes: indexesOf(definition, behaviours),
      refs: refsOf(definition, behaviours),
      ...(access !== undefined ? { access } : {}),
      ...(fieldRules.length > 0 ? { fieldRules } : {}),
      ...(views.length > 0 ? { views } : {}),
    }
  })
}

/**
 * The values of the driver as a schema expects them: the API stores whole numbers as `Long`, a schema of `number`s would refuse them, so a
 * `Long` within the safe integer range becomes a number (larger ones stay `Long`), `Int32` and `Double` become numbers. `ObjectId`, `Date`,
 * `Decimal128`, `Binary`, ... stay as they are.
 */
export function toSchemaValues(value: unknown): unknown {
  if (value instanceof Long) {
    return value.greaterThanOrEqual(Number.MIN_SAFE_INTEGER) && value.lessThanOrEqual(Number.MAX_SAFE_INTEGER) ? value.toNumber() : value
  }
  if (value instanceof Int32 || value instanceof Double) {
    return value.valueOf()
  }
  if (Array.isArray(value)) {
    return value.map(toSchemaValues)
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, toSchemaValues(entry)]))
  }
  return value
}

/**
 * 3.0.0 (plan 12 phase 18): the BSON number types of the input in the answer of the schema. The schema sees plain numbers
 * (`toSchemaValues`), so a `Long`, `Int32` or `Double` that was sent came back as a JS number and the driver wrote it as Int32 or Double.
 * Where the schema answers the same number at the same path, the value that was sent is put back; values the schema changed stay as it
 * answers them.
 */
export function restoreNumberTypes(input: unknown, output: unknown): unknown {
  if (typeof output === 'number' && (input instanceof Long || input instanceof Int32 || input instanceof Double)) {
    return Number(input.valueOf()) === output ? input : output
  }
  if (Array.isArray(output) && Array.isArray(input)) {
    return output.map((entry, index) => restoreNumberTypes(input[index], entry))
  }
  if (isPlainObject(output) && isPlainObject(input)) {
    return Object.fromEntries(Object.entries(output).map(([key, entry]) => [key, restoreNumberTypes((input as Document)[key], entry)]))
  }
  return output
}

/** A path of a Standard Schema issue in dot notation (`items.0.qty`), after the position of the document (`[3].qty`) if given. */
export function issuePath(path: StandardSchemaV1.Issue['path'], position?: number): string {
  const segments = (path ?? []).map(segment => String(typeof segment === 'object' && segment !== null ? segment.key : segment))
  const prefix = position !== undefined ? `[${position}]` : ''
  const rest = segments.join('.')
  return prefix === '' ? rest : rest === '' ? prefix : `${prefix}.${rest}`
}

export type DocumentValidation = { document: Document, issues?: undefined } | { issues: ValidationIssue[] }

/**
 * Validates a document with the schema of its declaration. A valid document is answered as the schema returns it (defaults and transforms
 * applied) with the `_id` of the input; `position` starts the paths of the issues.
 */
export async function validateDocument(declared: DeclaredCollection, document: Document, position?: number): Promise<DocumentValidation> {
  const schema = declared.definition.schema['~standard']
  // 3.0.0: `_id` is validated only when the schema declares it (a strict object without `_id` takes documents with one)
  const { _id, ...withoutId } = document
  let result = await schema.validate(toSchemaValues('_id' in document ? withoutId : document))
  if ('_id' in document && result.issues !== undefined && result.issues.some(issue => issuePath(issue.path) === '_id' || issuePath(issue.path).startsWith('_id.'))) {
    result = await schema.validate(toSchemaValues(document))
  }
  if (result.issues !== undefined) {
    return { issues: result.issues.map(issue => ({ path: issuePath(issue.path, position), message: issue.message })) }
  }
  if (!isPlainObject(result.value)) {
    return { issues: [{ path: issuePath([], position), message: 'the schema of the collection does not answer an object' }] }
  }
  const validated: Document = { ...restoreNumberTypes(document, result.value) as Document }
  if ('_id' in document) {
    validated._id = document._id
  }
  return { document: validated }
}

const MaxLoggedIssues = 10

function describeIssues(issues: ValidationIssue[]): string {
  const shown = issues.slice(0, MaxLoggedIssues).map(issue => (issue.path === '' ? issue.message : `${issue.path}: ${issue.message}`))
  return shown.join('; ') + (issues.length > MaxLoggedIssues ? `; ${issues.length - MaxLoggedIssues} more` : '')
}

/**
 * The interceptors that validate the documents of the given declarations (stage `validate`, after every hook that changes them): `error`
 * refuses invalid documents with 400 and their issues, `warn` logs them and writes them unchanged, valid documents are written as the
 * schema returns them. Operator updates (`$set`, ...) are not validated here, the validator of MongoDB covers them.
 */
function validationInterceptors(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  const declaredFor = (collection: string): DeclaredCollection | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) && declared.validation !== 'off' ? declared : undefined
  }
  const refuseOrWarn = (declared: DeclaredCollection, issues: ValidationIssue[], what: string): void => {
    const target = `${declared.databaseName}${CollectionSeparator}${declared.definition.name}`
    if (declared.validation === 'error') {
      throw MongocampError.validation(issues, `${what} does not match the schema of the collection ${declared.definition.name}`)
    }
    context.logger.warn(`[mongocamp] ${what} does not match the schema of the collection ${target}, written anyway (validation warn): ${describeIssues(issues)}`)
  }
  const removeInsert = context.interceptors.on('document:beforeInsert', async (event: WriteInterceptorPayloads['document:beforeInsert']) => {
    const declared = declaredFor(event.collectionName)
    if (declared === undefined) {
      return
    }
    const issues: ValidationIssue[] = []
    const documents = [...event.documents]
    for (const [index, document] of event.documents.entries()) {
      const position = event.source === 'insert' ? undefined : event.lines?.[index] ?? index
      const result = await validateDocument(declared, document, position)
      if (result.issues !== undefined) {
        issues.push(...result.issues)
      }
      else {
        documents[index] = result.document
      }
    }
    if (issues.length > 0) {
      const what = event.source === 'insert' ? 'the document' : event.source === 'import' ? 'documents of the import (positions are line numbers)' : 'documents of the request'
      refuseOrWarn(declared, issues, what)
    }
    event.documents = documents
  }, { stage: 'validate' })
  const removeReplace = context.interceptors.on('document:beforeReplace', async (event: WriteInterceptorPayloads['document:beforeReplace']) => {
    const declared = declaredFor(event.collectionName)
    if (declared === undefined) {
      return
    }
    const result = await validateDocument(declared, event.document)
    if (result.issues !== undefined) {
      refuseOrWarn(declared, result.issues, 'the document')
      return
    }
    event.document = result.document
  }, { stage: 'validate' })
  return () => {
    removeInsert()
    removeReplace()
  }
}

/**
 * Registers declared collections in the server (`server.use(collections([orders, customers]))`), sets their validator in MongoDB
 * (`syncValidator`, awaited) and validates the documents written to them through the API (see `ValidationMode`). Several calls with
 * different declarations add up; a collection declared twice stops the feature. Stopped by `server.close()`, which removes the
 * declarations and their validation (the validators stay in MongoDB).
 */
export function collections(definitions: MongocampCollectionDefinition[]): MongocampFeature {
  const names = definitions.map(definition => (definition.database !== undefined ? `${definition.database}${CollectionSeparator}` : '') + definition.name).sort()
  return {
    name: `collections(${names.join(',')})`,
    setup: async (context) => {
      const declared = declare(context, definitions)
      const remove = context.collections.add(declared)
      for (const entry of declared) {
        entry.sync = await syncValidator(context.database.db(entry.databaseName), entry, context.logger)
        if (entry.behaviours.softDelete !== undefined) {
          await syncPurgeIndex(context.database.db(entry.databaseName), entry, context.logger)
        }
        // also without declared indexes: own indexes of an earlier declaration are dropped then
        entry.indexSync = await syncIndexes(context.database.db(entry.databaseName), entry, context.logger)
        await reportInvalidDocuments(context, entry)
      }
      const own = new Set<MongocampCollectionDefinition>(definitions)
      const stopValidation = declared.some(entry => entry.validation !== 'off') ? validationInterceptors(context, own) : () => {}
      const guarded = declared.some((entry) => {
        const paths = guardedPaths(entry.behaviours)
        return paths.system.length > 0 || paths.protected.length > 0
      })
      const versioned = declared.some(entry => entry.behaviours.versioned !== undefined)
      // the version a client sent is taken before the guard removes it
      const stopVersionCapture = versioned ? registerVersionCapture(context, own) : () => {}
      // the guard first: its interceptor of the stage system puts the stored values of a replace back before the behaviours write theirs
      const stopGuard = guarded ? registerGuard(context, own) : () => {}
      const stopTimestamps = declared.some(entry => entry.behaviours.timestamps !== undefined) ? registerTimestamps(context, own) : () => {}
      // after the guard (stored counter back) and timestamps (new updatedAt in timestamp mode)
      const stopVersioned = versioned ? registerVersioned(context, own) : () => {}
      const stopSoftDelete = declared.some(entry => entry.behaviours.softDelete !== undefined) ? registerSoftDelete(context, own) : () => {}
      const stopOwner = declared.some(entry => entry.behaviours.owner !== undefined) ? registerOwner(context, own) : () => {}
      const stopTenant = declared.some(entry => entry.behaviours.tenant !== undefined) ? registerTenant(context, own) : () => {}
      // 2.10.0: after the guard (a create rule sees the document without the fields a client cannot write), next to owner
      const stopAccess = declared.some(entry => entry.access !== undefined || entry.fieldRules !== undefined) ? registerAccess(context, own) : () => {}
      // 2.11.0: the last of the stage system (it moves the result of the behaviours into the working copy of a published document)
      const stopFileRefs = declared.some(entry => entry.refs.some(ref => ref.bucket !== undefined)) ? registerFileRefs(context, own) : () => {}
      const stopDrafts = declared.some(entry => entry.behaviours.drafts !== undefined) ? registerDrafts(context, own) : () => {}
      const audited = declared.some(entry => entry.behaviours.audit !== undefined)
      if (audited) {
        await ensureAuditIndexes(context)
      }
      const stopAudit = audited ? registerAudit(context, own) : () => {}
      // 3.0.0: embeddings through the job queue
      const stopEmbedding = declared.some(entry => entry.behaviours.embedding !== undefined) ? registerEmbedding(context, own) : () => {}
      // 3.0.0: the hooks of the declarations, stage change (after the guard, before Nitro hooks, validation and behaviours)
      const stopHooks = declared.some(entry => entry.definition.hooks !== undefined) ? registerDeclarationHooks(context, own) : () => {}
      return () => {
        stopEmbedding()
        stopHooks()
        stopAudit()
        stopDrafts()
        stopFileRefs()
        stopVersioned()
        stopVersionCapture()
        stopAccess()
        stopTenant()
        stopOwner()
        stopSoftDelete()
        stopTimestamps()
        stopGuard()
        stopValidation()
        remove()
      }
    },
  }
}
