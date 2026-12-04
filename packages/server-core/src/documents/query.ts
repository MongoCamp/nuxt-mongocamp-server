import type { Collection, Document, Sort } from 'mongodb'
import { Double, Int32, Long } from 'mongodb'
import type { ExtendedJsonMode } from '../bson/response'
import { documentToJson } from '../bson/response'
import { afterFilter, cursorProjection, cursorSort, decodeCursor, encodeCursor, stripAdded } from '../http/cursor'
import type { CountMode, PaginationInfo, Paging } from '../http/paging'
import { paginationInfo, resolvePaging } from '../http/paging'
import { isSessionBound } from './session'

/**
 * Paginated reads of documents (`MongoPaginatedFilter`, `MongoPaginatedAggregation`). Documents are read with `promoteValues: false`, so
 * Int32, Int64 and doubles keep their type for the canonical Extended JSON (and `bsonRegExp: true`); the default format writes them as
 * plain numbers.
 */

// BSON regular expressions stay BSONRegExp: options like `x` have no JavaScript RegExp flag
export const readOptions = { promoteValues: false, bsonRegExp: true } as const

/** Numbers of a sort or projection as plain numbers: the driver accepts only plain numbers as directions. */
export function plainNumbers(value: unknown): unknown {
  if (value instanceof Long || value instanceof Int32 || value instanceof Double) {
    return Number(value.valueOf())
  }
  if (Array.isArray(value)) {
    return value.map(plainNumbers)
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, plainNumbers(entry)]))
  }
  return value
}

/** `sort=-age&sort=name` → `{ age: -1, name: 1 }`, `projection=name` → `{ name: 1 }`. */
export function sortFromList(fields: string[]): Record<string, number> {
  return Object.fromEntries(fields.map(field => (field.startsWith('-') ? [field.slice(1), -1] : [field, 1])))
}

export function projectionFromList(fields: string[]): Record<string, number> {
  return Object.fromEntries(fields.map(field => [field, 1]))
}

export interface FindRequest {
  filter: Record<string, unknown>
  sort: Record<string, unknown>
  projection: Record<string, unknown>
}

export interface Page {
  items: Record<string, unknown>[]
  info: PaginationInfo
}

/**
 * The number of documents that match the filter, or `undefined` for `count=none`. Without a filter the count comes from the collection
 * metadata (`estimatedDocumentCount`) instead of a scan of the whole collection.
 */
export async function countMatching(collection: Collection, filter: Document, count: CountMode = 'exact'): Promise<number | undefined> {
  if (count === 'none') {
    return undefined
  }
  // estimatedDocumentCount is not allowed in a transaction (and would read outside of it)
  return Object.keys(filter).length === 0 && !isSessionBound(collection) ? collection.estimatedDocumentCount() : collection.countDocuments(filter)
}

/** One page of a find with its pagination: by page number (`skip`) or, with `paging.after`, by cursor (`http/cursor.ts`). */
export async function readPage(collection: Collection, request: FindRequest, paging: Paging, count: CountMode = 'exact'): Promise<{ documents: Document[], info: PaginationInfo }> {
  const { rows, page, skip } = resolvePaging(paging)
  const sort = plainNumbers(request.sort) as Record<string, 1 | -1>
  const projection = plainNumbers(request.projection) as Record<string, unknown>
  const total = () => countMatching(collection, request.filter, count)
  // 3.0.0: in a transaction one after the other (see isSessionBound), otherwise in parallel
  const both = async (documents: () => Promise<Document[]>): Promise<[number | undefined, Document[]]> => isSessionBound(collection)
    ? [await total(), await documents()]
    : Promise.all([total(), documents()])
  if (paging.after === undefined) {
    let cursor = collection.find(request.filter, readOptions)
    if (Object.keys(sort).length > 0) {
      cursor = cursor.sort(sort)
    }
    if (Object.keys(projection).length > 0) {
      cursor = cursor.project(projection)
    }
    const [allCount, documents] = await both(() => cursor.skip(skip).limit(rows).toArray())
    return { documents, info: paginationInfo(allCount, rows, page) }
  }
  const sortKeys = cursorSort(sort)
  const after = paging.after === '' ? undefined : afterFilter(sortKeys, decodeCursor(paging.after, sortKeys))
  const filter = after === undefined ? request.filter : Object.keys(request.filter).length === 0 ? after : { $and: [request.filter, after] }
  const read = cursorProjection(projection, sortKeys)
  let cursor = collection.find(filter, readOptions).sort(sortKeys as Sort)
  if (Object.keys(read.projection).length > 0) {
    cursor = cursor.project(read.projection)
  }
  const [allCount, documents] = await both(() => cursor.limit(rows).toArray())
  const next = documents.length === rows ? encodeCursor(sortKeys, documents.at(-1)!) : undefined
  return { documents: documents.map(document => stripAdded(document, read.added, projection)), info: paginationInfo(allCount, rows, undefined, next) }
}

export async function paginatedFind(collection: Collection, request: FindRequest, paging: Paging, mode?: ExtendedJsonMode, count: CountMode = 'exact'): Promise<Page> {
  const { documents, info } = await readPage(collection, request, paging, count)
  return { items: documents.map(document => documentToJson(document, mode)), info }
}

function numberOf(value: unknown): number {
  if (typeof value === 'number') {
    return value
  }
  if (value && typeof value === 'object' && 'valueOf' in value) {
    return Number((value as { valueOf: () => unknown }).valueOf())
  }
  return 0
}

/**
 * A pipeline with its page and the total in one `$facet` (the `$count` stage gives no document for an empty result); with `count=none`
 * just the page (`$skip` and `$limit`), so the server can stop after the page instead of running the whole pipeline.
 */
export async function paginatedAggregation(
  collection: Collection,
  pipeline: Document[],
  allowDiskUse: boolean,
  paging: Paging,
  count: CountMode = 'exact',
): Promise<{ documents: Document[], info: PaginationInfo }> {
  const { rows, page, skip } = resolvePaging(paging)
  if (count === 'none') {
    const documents = await collection.aggregate(pagedPipeline(pipeline, skip, rows), { allowDiskUse, ...readOptions }).toArray()
    return { documents, info: paginationInfo(undefined, rows, page) }
  }
  const facet = { $facet: { metadata: [{ $count: 'total' }], data: [{ $skip: skip }, { $limit: rows }] } }
  const [result] = await collection.aggregate([...pipeline, facet], { allowDiskUse, ...readOptions }).toArray()
  const metadata = Array.isArray(result?.metadata) ? result.metadata as Document[] : []
  const total = metadata.length === 0 ? 0 : numberOf(metadata[0]!.total)
  return { documents: Array.isArray(result?.data) ? result.data as Document[] : [], info: paginationInfo(total, rows, page) }
}

/** The pipeline with one page and no count, for `count=none`. */
export function pagedPipeline(pipeline: Document[], skip: number, rows: number): Document[] {
  return [...pipeline, ...(skip > 0 ? [{ $skip: skip }] : []), { $limit: rows }]
}
