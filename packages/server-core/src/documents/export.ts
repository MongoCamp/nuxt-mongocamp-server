import type { Collection, Document, FindCursor } from 'mongodb'
import { stringifyJson } from '../bson/json'
import type { ExtendedJsonMode } from '../bson/response'
import { documentToJson } from '../bson/response'
import { MongocampError } from '../http/errors'
import { plainNumbers } from './query'

/**
 * The documents of a collection as a download (`DocumentExportService.scala`): ndjson, one JSON array, or csv. Nothing is collected,
 * every document is written when the cursor delivers it, and the cursor is read only as fast as the client reads the stream.
 */

export type ExportFormat = 'ndjson' | 'json' | 'csv'

export const ExportFormats: ExportFormat[] = ['ndjson', 'json', 'csv']

/** The number of documents that are looked at to find the columns of a csv export without `projection`. */
export const ColumnSample = 1000

export function parseExportFormat(value: string | null): ExportFormat {
  const text = (value ?? 'ndjson').trim().toLowerCase()
  const format = ExportFormats.find(candidate => candidate === text)
  if (!format) {
    throw MongocampError.badRequest(`format has to be ${ExportFormats.join(', ')}, not \`${value}\``)
  }
  return format
}

/** A cell: a text as it is, nothing for null, everything else (numbers, dates, objects, lists) as JSON; quoted when it needs it. */
export function csvCell(value: unknown): string {
  let text: string
  if (value === null || value === undefined) {
    text = ''
  }
  else if (typeof value === 'string') {
    text = value
  }
  else {
    text = stringifyJson(value)
  }
  return /[,"\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function csvHeader(columns: string[]): string {
  return `${columns.map(csvCell).join(',')}\r\n`
}

export function csvRow(columns: string[], document: Record<string, unknown>): string {
  return `${columns.map(column => csvCell(document[column])).join(',')}\r\n`
}

/** The text pieces of an export from documents in the response format (default or Extended JSON). */
export async function* renderExport(format: ExportFormat, documents: AsyncIterable<Record<string, unknown>>, columns: string[]): AsyncGenerator<string> {
  if (format === 'csv') {
    yield csvHeader(columns)
    for await (const document of documents) {
      yield csvRow(columns, document)
    }
    return
  }
  if (format === 'ndjson') {
    for await (const document of documents) {
      yield `${stringifyJson(document)}\n`
    }
    return
  }
  yield '['
  let first = true
  for await (const document of documents) {
    yield `${first ? '' : ','}${stringifyJson(document)}`
    first = false
  }
  yield ']'
}

export interface ExportQuery {
  filter: Record<string, unknown>
  sort: Record<string, unknown>
  projection: Record<string, unknown>
  limit?: number
}

export function exportCursor(collection: Collection, query: ExportQuery): FindCursor<Document> {
  let cursor = collection.find(query.filter, { promoteValues: false, bsonRegExp: true })
  if (Object.keys(query.sort).length > 0) {
    cursor = cursor.sort(plainNumbers(query.sort) as Record<string, 1 | -1>)
  }
  if (Object.keys(query.projection).length > 0) {
    cursor = cursor.project(plainNumbers(query.projection) as Document)
  }
  if (query.limit !== undefined) {
    cursor = cursor.limit(query.limit)
  }
  return cursor
}

async function* converted(cursor: FindCursor<Document>, mode?: ExtendedJsonMode): AsyncGenerator<Record<string, unknown>> {
  for await (const document of cursor) {
    yield documentToJson(document, mode)
  }
}

/** A byte stream of the export; the cursor is closed when the stream ends, fails or the client is gone. */
export function exportStream(cursor: FindCursor<Document>, format: ExportFormat, columns: string[], mode?: ExtendedJsonMode): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const pieces = renderExport(format, converted(cursor, mode), columns)
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await pieces.next()
        if (done) {
          controller.close()
          await cursor.close()
        }
        else {
          controller.enqueue(encoder.encode(value))
        }
      }
      catch (error) {
        // the status is 200 by then: a failure ends the stream
        await cursor.close().catch(() => {})
        controller.error(error)
      }
    },
    async cancel() {
      await pieces.return(undefined)
      await cursor.close()
    },
  })
}

/** The file name of the download: the collection name with everything but letters, digits, `.`, `_` and `-` replaced. */
export function exportFileName(collection: string, format: ExportFormat): string {
  return `${collection.replace(/[^\w.-]/g, '_')}.${format}`
}
