import type { Document } from 'mongodb'
import { instantString } from '../bson/iso-instant'
import { legacyDocument } from '../bson/response'
import type { MongocampDatabase } from '../database'
import { databaseOf, parseCollectionName } from './names'

/** `collStats` of a collection (`CollectionStatusService.scala`, driver `CollectionStatus`). */

export interface CollectionStatus {
  ns: string
  collectionType: string
  scaleFactor: number
  size: number
  count: number
  storageSize: number
  avgObjSize: number
  nindexes: number
  indexSizes: Record<string, unknown>
  totalIndexSize: number
  ok: number
  fetched: string
  map: Record<string, unknown>
}

function numberOf(document: Document, key: string): number {
  const value = document[key] as unknown
  if (typeof value === 'number') {
    return value
  }
  if (value && typeof value === 'object' && 'valueOf' in value) {
    const number = Number((value as { valueOf: () => unknown }).valueOf())
    return Number.isFinite(number) ? number : 0
  }
  return 0
}

function intOf(document: Document, key: string): number {
  return Math.trunc(numberOf(document, key))
}

export async function collectionStats(database: MongocampDatabase, collection: string): Promise<Document> {
  const name = parseCollectionName(collection)
  return databaseOf(database, name).command({ collStats: name.name })
}

export function toCollectionStatus(stats: Document): CollectionStatus {
  const map = legacyDocument(stats)
  return {
    ns: String(stats.ns ?? '-'),
    collectionType: String(stats.type ?? 'Standard'),
    scaleFactor: typeof stats.scaleFactor === 'number' ? stats.scaleFactor : 0,
    size: numberOf(stats, 'size'),
    count: intOf(stats, 'count'),
    storageSize: numberOf(stats, 'storageSize'),
    avgObjSize: intOf(stats, 'avgObjSize'),
    nindexes: intOf(stats, 'nindexes'),
    indexSizes: (map.indexSizes as Record<string, unknown> | undefined) ?? {},
    totalIndexSize: intOf(stats, 'totalIndexSize'),
    ok: intOf(stats, 'ok'),
    fetched: instantString(new Date()),
    map,
  }
}

// the details of the database name the host of the server and the namespace, that is internal topology
const serverFields = new Set(['host', 'ns', 'localTime'])

export function removeServerFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(removeServerFields)
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !serverFields.has(key)).map(([key, entry]) => [key, removeServerFields(entry)]))
  }
  return value
}
