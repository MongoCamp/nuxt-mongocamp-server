import { createHash } from 'node:crypto'
import type { Document } from 'mongodb'
import type { MongocampContext } from '../context'
import { collectionOf } from './names'
import type { MongocampCollectionDefinition } from './declarations'

/**
 * Embeddings (3.2.0, plan 12 phase 32): a declaration keeps a vector field in sync with text fields of its documents.
 *
 *   defineMongocampCollection({
 *     name: 'articles',
 *     schema,
 *     embedding: { from: ['title', 'body'], dimensions: 1536, embed: texts => openai.embed(texts) },
 *   })
 *
 * - After an insert, update or restore the documents go to the job queue (`mongocamp.embed`): the write itself stays fast, a failing
 *   embedding service is retried.
 * - The job joins the `from` fields to one text, hashes it, and calls `embed` only for documents whose text changed since the stored
 *   hash; the vector and the hash are written with the driver (no events, no new job).
 * - The vector field and its hash are system fields (clients cannot write them) and hidden from every answer unless `readable: true`;
 *   server code reads them with the driver (a vector search with `$vectorSearch` needs MongoDB Atlas and is an idea for later).
 * - `backfillEmbeddings` (CLI `mongocamp embed <collection>`) fills the documents that were stored before or whose text changed.
 */

export interface EmbeddingOptions {
  /** The fields whose text is embedded (dot paths; strings, numbers and arrays of them). */
  from: readonly string[]
  /** The vector field, default `embedding`. */
  field?: string
  /** The length of every vector; a vector of another length fails the job. */
  dimensions: number
  /** Answers one vector per text, in order. */
  embed: (texts: string[]) => Promise<number[][]> | number[][]
  /** Documents per call of `embed` (default 64). */
  batchSize?: number
  /** Answer the vector in reads (default false: hidden). */
  readable?: boolean
}

export interface ResolvedEmbedding {
  from: string[]
  field: string
  /** The field of the hash of the embedded text: `<field>Hash`. */
  hashField: string
  dimensions: number
  embed: EmbeddingOptions['embed']
  batchSize: number
  readable: boolean
}

export const EmbedJob = 'mongocamp.embed'
export const DefaultEmbeddingField = 'embedding'
const DefaultBatchSize = 64

export function resolveEmbedding(options: unknown, checkPath: (path: unknown, what: string) => string): ResolvedEmbedding | undefined {
  if (options === undefined) {
    return undefined
  }
  const value = options as EmbeddingOptions
  if (value === null || typeof value !== 'object') {
    throw new TypeError('embedding must be { from, dimensions, embed }')
  }
  if (!Array.isArray(value.from) || value.from.length === 0) {
    throw new Error('embedding.from needs at least one field')
  }
  if (!Number.isInteger(value.dimensions) || value.dimensions < 1) {
    throw new Error('embedding.dimensions must be a whole number > 0')
  }
  if (typeof value.embed !== 'function') {
    throw new TypeError('embedding.embed must be a function (texts) => vectors')
  }
  const field = value.field !== undefined ? checkPath(value.field, 'embedding.field') : DefaultEmbeddingField
  const batchSize = value.batchSize ?? DefaultBatchSize
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error('embedding.batchSize must be a whole number > 0')
  }
  return {
    from: value.from.map(path => checkPath(path, 'a field of embedding.from')),
    field,
    hashField: `${field}Hash`,
    dimensions: value.dimensions,
    embed: value.embed,
    batchSize,
    readable: value.readable === true,
  }
}

function valueAt(document: Document, path: string): unknown {
  let current: unknown = document
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') {
      return undefined
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) {
    return ''
  }
  if (Array.isArray(value)) {
    return value.map(textOf).filter(text => text !== '').join('\n')
  }
  return typeof value === 'object' ? '' : String(value)
}

/** The text of a document that is embedded: the `from` fields, one per line. */
export function embeddingText(embedding: ResolvedEmbedding, document: Document): string {
  return embedding.from.map(path => textOf(valueAt(document, path))).filter(text => text !== '').join('\n')
}

export function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Embeds the documents of the ids whose text changed (or has no vector yet); answers how many were embedded. An empty text removes the
 * vector. A vector of the wrong length throws (the job is retried, then stays failed).
 */
export async function embedDocuments(context: Pick<MongocampContext, 'database'>, collection: string, embedding: ResolvedEmbedding, ids: unknown[]): Promise<number> {
  const target = collectionOf(context.database, collection)
  const documents = await target.find({ _id: { $in: ids } } as Document).toArray()
  const changed = documents.map(document => ({ document, text: embeddingText(embedding, document) }))
    .map(entry => ({ ...entry, hash: textHash(entry.text) }))
    .filter(entry => valueAt(entry.document, embedding.hashField) !== entry.hash || valueAt(entry.document, embedding.field) === undefined)
  const empty = changed.filter(entry => entry.text === '')
  for (const entry of empty) {
    await target.updateOne({ _id: entry.document['_id'] }, { $unset: { [embedding.field]: '' }, $set: { [embedding.hashField]: entry.hash } })
  }
  const filled = changed.filter(entry => entry.text !== '')
  for (let start = 0; start < filled.length; start += embedding.batchSize) {
    const batch = filled.slice(start, start + embedding.batchSize)
    const vectors = await embedding.embed(batch.map(entry => entry.text))
    if (!Array.isArray(vectors) || vectors.length !== batch.length) {
      throw new Error(`embed answered ${Array.isArray(vectors) ? vectors.length : 'no'} vectors for ${batch.length} texts`)
    }
    for (const [index, entry] of batch.entries()) {
      const vector = vectors[index]!
      if (!Array.isArray(vector) || vector.length !== embedding.dimensions || !vector.every(value => typeof value === 'number' && Number.isFinite(value))) {
        throw new Error(`embed answered a vector of ${Array.isArray(vector) ? vector.length : 'no'} numbers, the declaration has ${embedding.dimensions} dimensions`)
      }
      // only when the text is still the embedded one (a write in between gets its own job)
      await target.updateOne({ _id: entry.document['_id'], [embedding.hashField]: valueAt(entry.document, embedding.hashField) ?? null } as Document, { $set: { [embedding.field]: vector, [embedding.hashField]: entry.hash } })
    }
  }
  return changed.length
}

interface EmbedJobPayload {
  collection: string
  ids: unknown[]
}

/** The ids of the documents of a write event. */
function idsOf(event: Record<string, unknown>): unknown[] {
  const documents = event['documents'] as Document[] | undefined
  if (documents !== undefined) {
    return documents.map(document => document['_id'])
  }
  const inserted = (event['insertResponse'] as { insertedIds?: unknown[] } | undefined)?.insertedIds
  if (inserted !== undefined) {
    return inserted
  }
  return ((event['oldValues'] as Document[] | undefined) ?? []).map(document => document['_id']).filter(id => id !== undefined)
}

/** The jobs of the writes of the declarations of `own` with `embedding`, and the handler of the jobs; the returned function stops both. */
export function registerEmbedding(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  const embeddingOf = (collection: string): ResolvedEmbedding | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) ? declared.behaviours.embedding : undefined
  }
  const stops: Array<() => void> = []
  for (const event of ['document:create', 'document:update', 'document:restore'] as const) {
    stops.push(context.events.on(event, (payload) => {
      const record = payload as unknown as Record<string, unknown>
      const collection = String(record['collectionName'])
      const ids = idsOf(record)
      if (ids.length > 0) {
        void context.queue.enqueue(EmbedJob, { collection, ids } satisfies EmbedJobPayload, { retries: 5, backoff: { type: 'exponential', delayMs: 2000 } })
          .catch(error => context.logger.error('[mongocamp] an embedding job could not be queued', error))
      }
    }, { collections: collection => embeddingOf(collection) !== undefined }))
  }
  stops.push(context.queue.handle<EmbedJobPayload>(EmbedJob, async ({ payload }) => {
    const embedding = embeddingOf(payload.collection)
    if (embedding !== undefined) {
      await embedDocuments(context, payload.collection, embedding, payload.ids)
    }
  }))
  return () => stops.forEach(stop => stop())
}

/** Embeds the documents of a collection without a vector of their current text (CLI `mongocamp embed`); answers the number embedded. */
export async function backfillEmbeddings(context: MongocampContext, collection: string, onProgress?: (done: number) => void): Promise<number> {
  const embedding = context.collections.resolve(context, collection)?.behaviours.embedding
  if (embedding === undefined) {
    throw new Error(`the collection ${collection} is not declared with embedding`)
  }
  const target = collectionOf(context.database, collection)
  let embedded = 0
  let batch: unknown[] = []
  for await (const document of target.find({}, { projection: { _id: 1 } })) {
    batch.push(document['_id'])
    if (batch.length >= embedding.batchSize * 4) {
      embedded += await embedDocuments(context, collection, embedding, batch)
      onProgress?.(embedded)
      batch = []
    }
  }
  if (batch.length > 0) {
    embedded += await embedDocuments(context, collection, embedding, batch)
    onProgress?.(embedded)
  }
  return embedded
}
