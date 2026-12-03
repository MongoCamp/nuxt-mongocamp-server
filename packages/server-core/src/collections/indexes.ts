import { createHash } from 'node:crypto'
import type { Document } from 'mongodb'
import { BSON } from 'mongodb'
import type { ResolvedBehaviours } from './behaviours'
import { checkFieldPath } from './behaviours'

/**
 * Indexes of declared collections (2.4.0): the shortest form that says what is needed, the indexes the behaviours need added by
 * themselves. The sync at the start (`index-sync.ts`) creates them; it only manages its own indexes (names `mongocamp_idx_*`).
 *
 *   indexes: [
 *     'status',                                            // { status: 1 }
 *     '-createdAt',                                        // { createdAt: -1 }
 *     ['customerId', '-createdAt'],                        // compound
 *     { fields: { number: 1 }, unique: true },             // with options
 *     { fields: { text: 'text' } },                        // text index
 *     { fields: { expiresAt: 1 }, expireAfterSeconds: 0 }, // TTL
 *   ]
 */

export type IndexDirection = 1 | -1 | 'text'

export interface IndexOptions {
  fields: Record<string, IndexDirection>
  unique?: boolean
  sparse?: boolean
  /** TTL: documents expire this many seconds after the date in the (single) field. */
  expireAfterSeconds?: number
  partialFilterExpression?: Document
  collation?: Document
  /** A name of your own (prefixed with `mongocamp_idx_`); default made of the fields. */
  name?: string
}

/** A field (`'status'`, `'-createdAt'`), fields of a compound index, or an index with options. */
export type IndexDeclaration = string | readonly string[] | IndexOptions

export const OwnIndexPrefix = 'mongocamp_idx_'

export interface ResolvedIndex {
  name: string
  key: Record<string, IndexDirection>
  options: Document
  /** Key and options, to see whether a stored index is still the declared one. */
  fingerprint: string
  /** Declared, or added for a behaviour. */
  origin: 'declaration' | 'owner' | 'tenant' | 'search'
  /** The partial filter was added by soft delete (2.6.0: told in the declaration answer). */
  softDeleteFilter?: boolean
}

/** `'-createdAt'` → `['createdAt', -1]`. */
function directedField(field: string, what: string): [string, 1 | -1] {
  const descending = field.startsWith('-')
  return [checkFieldPath(descending ? field.slice(1) : field, what), descending ? -1 : 1]
}

function keyOf(declaration: IndexDeclaration, what: string): { key: Record<string, IndexDirection>, options: Partial<IndexOptions> } {
  if (typeof declaration === 'string') {
    return { key: Object.fromEntries([directedField(declaration, what)]), options: {} }
  }
  if (Array.isArray(declaration)) {
    if (declaration.length === 0) {
      throw new Error(`${what} has no fields`)
    }
    return { key: Object.fromEntries((declaration as readonly string[]).map(field => directedField(field, what))), options: {} }
  }
  const { fields, ...options } = declaration as IndexOptions
  if (fields === null || typeof fields !== 'object' || Object.keys(fields).length === 0) {
    throw new Error(`${what} has no fields`)
  }
  for (const [field, direction] of Object.entries(fields)) {
    checkFieldPath(field, what)
    if (direction !== 1 && direction !== -1 && direction !== 'text') {
      throw new Error(`${what}: the direction of ${field} must be 1, -1 or 'text'`)
    }
  }
  const known = ['unique', 'sparse', 'expireAfterSeconds', 'partialFilterExpression', 'collation', 'name']
  const unknown = Object.keys(options).filter(key => !known.includes(key))
  if (unknown.length > 0) {
    throw new Error(`${what} has unknown options ${unknown.join(', ')} (known: fields, ${known.join(', ')})`)
  }
  return { key: { ...fields }, options }
}

/** The name of an index: the given one or one made of the fields, always with the prefix of the sync. */
function nameOf(key: Record<string, IndexDirection>, name: string | undefined): string {
  const base = name ?? Object.entries(key).map(([field, direction]) => `${field.replaceAll('.', '_')}_${direction}`).join('_')
  const full = base.startsWith(OwnIndexPrefix) ? base : `${OwnIndexPrefix}${base}`
  // MongoDB allows long names, but names stay readable: a hash for the rest of very long ones
  return full.length <= 100 ? full : `${full.slice(0, 80)}_${createHash('sha256').update(full).digest('hex').slice(0, 12)}`
}

function fingerprintOf(key: Document, options: Document): string {
  return createHash('sha256').update(BSON.EJSON.stringify({ key, options }, { relaxed: false })).digest('hex').slice(0, 16)
}

function resolved(key: Record<string, IndexDirection>, options: Document, name: string | undefined, origin: ResolvedIndex['origin']): ResolvedIndex {
  return { name: nameOf(key, name), key, options, fingerprint: fingerprintOf(key, options), origin }
}

/**
 * The indexes of a declaration: the declared ones and the ones of its behaviours (an index on the owner field; with soft delete, unique
 * indexes count only documents that are not deleted, so a deleted value can be used again).
 */
export function resolveIndexes(declarations: readonly IndexDeclaration[] | undefined, behaviours: ResolvedBehaviours): ResolvedIndex[] {
  if (declarations !== undefined && !Array.isArray(declarations)) {
    throw new Error('indexes must be a list')
  }
  const indexes: ResolvedIndex[] = (declarations ?? []).map((declaration, position) => {
    const what = `indexes[${position}]`
    const { key, options } = keyOf(declaration, what)
    const textFields = Object.values(key).filter(direction => direction === 'text').length
    if (options.expireAfterSeconds !== undefined) {
      if (Object.keys(key).length !== 1 || textFields > 0) {
        throw new Error(`${what}: an index with expireAfterSeconds has exactly one field (not text)`)
      }
      if (typeof options.expireAfterSeconds !== 'number' || options.expireAfterSeconds < 0) {
        throw new Error(`${what}: expireAfterSeconds must be 0 or more`)
      }
    }
    const indexOptions: Document = {}
    for (const option of ['unique', 'sparse', 'expireAfterSeconds', 'partialFilterExpression', 'collation'] as const) {
      if (options[option] !== undefined) {
        indexOptions[option] = options[option]
      }
    }
    if (indexOptions.unique === true && behaviours.softDelete !== undefined && indexOptions.partialFilterExpression === undefined) {
      // a deleted document keeps its value: without this, a deleted value could not be used again. `null` matches a missing field;
      // `$exists: false` is not allowed in a partial index (it is a $not)
      indexOptions.partialFilterExpression = { [behaviours.softDelete.field]: null }
      return { ...resolved(key, indexOptions, options.name, 'declaration'), softDeleteFilter: true }
    }
    return resolved(key, indexOptions, options.name, 'declaration')
  })
  if (indexes.filter(index => Object.values(index.key).includes('text')).length > 1) {
    throw new Error('a collection has at most one text index')
  }
  if (behaviours.owner !== undefined && !indexes.some(index => Object.keys(index.key)[0] === behaviours.owner!.field)) {
    // every read of an owner-scoped collection filters by the owner
    indexes.push(resolved({ [behaviours.owner.field]: 1 }, {}, undefined, 'owner'))
  }
  if (behaviours.search !== undefined) {
    // 2.10.0: the text index of search; a collection has at most one
    if (indexes.some(index => Object.values(index.key).includes('text'))) {
      throw new Error('search manages the text index of the collection: remove the declared text index')
    }
    const { fields, language } = behaviours.search
    indexes.push(resolved(Object.fromEntries(Object.keys(fields).map(field => [field, 'text' as const])), { weights: { ...fields }, default_language: language ?? 'english' }, 'search', 'search'))
  }
  if (behaviours.tenant !== undefined && !indexes.some(index => Object.keys(index.key)[0] === behaviours.tenant!.field)) {
    // 2.10.0: every read and write of a tenant collection filters by the tenant
    indexes.push(resolved({ [behaviours.tenant.field]: 1 }, {}, undefined, 'tenant'))
  }
  const names = new Set<string>()
  for (const index of indexes) {
    if (names.has(index.name)) {
      throw new Error(`two indexes are named ${index.name}`)
    }
    names.add(index.name)
  }
  return indexes
}
