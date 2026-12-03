import type { Document } from 'mongodb'
import { BSON } from 'mongodb'
import { isPlainObject } from '../bson/request'
import type { InferDocumentInput, MongocampCollectionDefinition } from '../collections/declarations'
import { CollectionSeparator } from '../collections/names'
import type { MongocampContext } from '../context'
import { createServerCollection } from '../documents/server-collection'
import type { DocumentService } from '../documents/service'

/**
 * Seeds (2.11.0): documents a database should have — for development, tests and demos. Upserted by their `key` fields through the API
 * rules as the user `system` (validation, timestamps, versions, audit apply), so a second run changes nothing. A Nuxt application keeps
 * them in `server/mongocamp/seeds/<name>.ts` (upserted at the start in development, `SEED_ON_START`); `mongocamp seed` and
 * `createMongocampTestServer({ seeds })` run them too.
 *
 *   export default defineMongocampSeed({ collection: customers, key: ['email'], documents: [{ email: 'ada@example.com', name: 'Ada' }] })
 */

export interface SeedDefinition<T = Document> {
  /** The collection: a declaration (typed documents) or its name as the routes take it (`customers`, `otherdb:customers`). */
  collection: MongocampCollectionDefinition | string
  /** The fields that identify a document (dot paths); the documents of a seed must have them. */
  key: readonly string[]
  documents: readonly T[] | (() => readonly T[] | Promise<readonly T[]>)
  /** Where the seed comes from (a file), for the messages; set by the Nuxt module. */
  source?: string
}

export interface SeedResult {
  collection: string
  inserted: number
  updated: number
  unchanged: number
}

/** Declares a seed; with a declaration as `collection`, the documents are typed by it. */
export function defineMongocampSeed<D extends MongocampCollectionDefinition>(definition: SeedDefinition<InferDocumentInput<D>> & { collection: D }): SeedDefinition<InferDocumentInput<D>>
export function defineMongocampSeed<T = Document>(definition: SeedDefinition<T> & { collection: string }): SeedDefinition<T>
export function defineMongocampSeed(definition: SeedDefinition): SeedDefinition {
  return checkSeed(definition)
}

/** Checks a seed (`defineMongocampSeed` without the typing). */
export function checkSeed(definition: SeedDefinition): SeedDefinition {
  const where = definition.source !== undefined ? ` (${definition.source})` : ''
  if (typeof definition.collection !== 'string' && (definition.collection === null || typeof definition.collection !== 'object' || typeof definition.collection.name !== 'string')) {
    throw new TypeError(`a seed needs a collection (a declaration or its name)${where}`)
  }
  if (!Array.isArray(definition.key) || definition.key.length === 0 || !definition.key.every(field => typeof field === 'string' && field !== '')) {
    throw new TypeError(`the seed of ${seedCollectionName(definition)} needs key fields${where}`)
  }
  if (!Array.isArray(definition.documents) && typeof definition.documents !== 'function') {
    throw new TypeError(`the documents of the seed of ${seedCollectionName(definition)} must be a list or a function${where}`)
  }
  return definition
}

/** The name of the collection of a seed as the routes take it. */
export function seedCollectionName(definition: Pick<SeedDefinition, 'collection'>): string {
  const { collection } = definition
  if (typeof collection === 'string') {
    return collection
  }
  return collection.database !== undefined ? `${collection.database}${CollectionSeparator}${collection.name}` : collection.name
}

function valueAt(document: Document, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (isPlainObject(value) ? value[key] : undefined), document)
}

/** A text of a value that does not depend on the order of the keys of objects, for comparing seed and stored values. */
function stable(value: unknown): string {
  const sorted = (entry: unknown): unknown => {
    if (Array.isArray(entry)) {
      return entry.map(sorted)
    }
    if (isPlainObject(entry)) {
      return Object.fromEntries(Object.keys(entry).sort().map(key => [key, sorted(entry[key])]))
    }
    return entry
  }
  return BSON.EJSON.stringify({ v: sorted(value) }, { relaxed: true })
}

/** Upserts the documents of the seeds by their keys, in the given order; answers what changed per seed. */
export async function runSeeds(context: MongocampContext, definitions: readonly SeedDefinition[], service: DocumentService = context.documents): Promise<SeedResult[]> {
  const results: SeedResult[] = []
  for (const definition of definitions) {
    checkSeed(definition)
    const name = seedCollectionName(definition)
    const where = definition.source !== undefined ? ` (${definition.source})` : ''
    const collection = createServerCollection<Document>(context, name, { user: 'system' }, service)
    const documents = typeof definition.documents === 'function' ? await definition.documents() : definition.documents
    const result: SeedResult = { collection: name, inserted: 0, updated: 0, unchanged: 0 }
    for (const [index, document] of documents.entries()) {
      const filter: Document = {}
      for (const field of definition.key) {
        const value = valueAt(document as Document, field)
        if (value === undefined) {
          throw new Error(`the document ${index} of the seed of ${name} has no key field ${field}${where}`)
        }
        filter[field] = value
      }
      const found = await collection.find({ filter, rowsPerPage: 2, count: 'none', withDeleted: true })
      if (found.length > 1) {
        throw new Error(`the key (${definition.key.join(', ')}) of the seed of ${name} matches ${found.length} documents: ${stable(filter)}${where}`)
      }
      const stored = found[0]
      try {
        if (stored === undefined) {
          await collection.insert({ ...document as Document })
          result.inserted += 1
          continue
        }
        const changes = Object.fromEntries(Object.entries(document as Document).filter(([field, value]) => field !== '_id' && stable(value) !== stable(stored[field])))
        if (Object.keys(changes).length === 0) {
          result.unchanged += 1
          continue
        }
        await collection.update(stored as { _id: unknown }, changes)
        result.updated += 1
      }
      catch (error) {
        throw new Error(`the seed of ${name} failed at document ${index}: ${error instanceof Error ? error.message : String(error)}${where}`, { cause: error })
      }
    }
    results.push(result)
  }
  return results
}
