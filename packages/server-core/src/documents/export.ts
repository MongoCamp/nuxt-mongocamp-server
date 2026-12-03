import type { Collection, Document, FindCursor } from 'mongodb'
import { stringifyJson } from '../bson/json'
import type { ExtendedJsonMode } from '../bson/response'
import { documentToJson } from '../bson/response'
import { withoutSecrets } from './secrets'
import { withoutHidden } from './field-access'
import { removeInternalNames } from '../http/database-errors'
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

/** A text a spreadsheet would run as a formula: it starts with `=`, `+`, `-`, `@`, a tab or a carriage return (OWASP CSV injection). */
const formulaStart = /^[=+\-@\t\r]/

/**
 * A cell: a text as it is, nothing for null, everything else (numbers, dates, objects, lists) as JSON; quoted when it needs it. With
 * `escapeFormulas` (`EXPORT_CSV_ESCAPE_FORMULAS`, 2.5.0) a text that a spreadsheet would run as a formula gets a leading `'`.
 */
export function csvCell(value: unknown, escapeFormulas = false): string {
  let text: string
  if (value === null || value === undefined) {
    text = ''
  }
  else if (typeof value === 'string') {
    text = escapeFormulas && formulaStart.test(value) ? `'${value}` : value
  }
  else {
    text = stringifyJson(value)
  }
  return /[,"\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function csvHeader(columns: string[], escapeFormulas = false): string {
  return `${columns.map(column => csvCell(column, escapeFormulas)).join(',')}\r\n`
}

export function csvRow(columns: string[], document: Record<string, unknown>, escapeFormulas = false): string {
  return `${columns.map(column => csvCell(document[column], escapeFormulas)).join(',')}\r\n`
}

/** The text pieces of an export from documents in the response format (default or Extended JSON). */
export async function* renderExport(format: ExportFormat, documents: AsyncIterable<Record<string, unknown>>, columns: string[], escapeFormulas = false): AsyncGenerator<string> {
  if (format === 'csv') {
    yield csvHeader(columns, escapeFormulas)
    for await (const document of documents) {
      yield csvRow(columns, document, escapeFormulas)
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
  limit?: number | undefined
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

/** Documents per expansion of an export (one query per reference and batch). */
export const ExportExpandBatch = 100

async function* converted(cursor: AsyncIterable<Document>, mode?: ExtendedJsonMode, secrets: readonly string[] = [], expand?: ExportStreamOptions['expand'], hidden: readonly string[] = []): AsyncGenerator<Record<string, unknown>> {
  if (expand === undefined) {
    for await (const document of cursor) {
      yield withoutSecrets(documentToJson(withoutHidden(document, hidden), mode), secrets)
    }
    return
  }
  let batch: Document[] = []
  const flush = async function* () {
    for (const document of await expand(batch.map(entry => withoutHidden(entry, hidden)))) {
      yield withoutSecrets(documentToJson(document, mode), secrets)
    }
    batch = []
  }
  for await (const document of cursor) {
    batch.push(document)
    if (batch.length >= ExportExpandBatch) {
      yield* flush()
    }
  }
  if (batch.length > 0) {
    yield* flush()
  }
}

/**
 * The end marker of `trailer=true` (2.1.0): a cut-off stream can be told from a complete one. ndjson and csv get a last line on success
 * and on failure; a json array is complete with its `]`, a failed one ends without it.
 */
export function endMarker(format: ExportFormat, count: number, capped = false): string {
  if (format === 'ndjson') {
    return `${stringifyJson(capped ? { $end: true, count, capped: true } : { $end: true, count })}\n`
  }
  return format === 'csv' ? `# end ${count}${capped ? ' capped' : ''}\r\n` : ''
}

export function errorMarker(format: ExportFormat, error: unknown): string {
  const message = removeInternalNames(error instanceof Error ? error.message : String(error))
  if (format === 'ndjson') {
    return `${stringifyJson({ $error: message })}\n`
  }
  return format === 'csv' ? `# error ${message.replaceAll(/[\r\n]+/g, ' ')}\r\n` : ''
}

export interface ExportStreamOptions {
  mode?: ExtendedJsonMode
  /** Fields that are never exported (`documents/secrets.ts`). */
  secrets?: readonly string[]
  /** Paths the caller may not read (2.10.0, field rules of the declaration), removed from every document. */
  hidden?: readonly string[]
  /** Writes `endMarker` / `errorMarker` at the end. */
  trailer?: boolean
  /** Expands the references of a batch of documents (2.4.0, query parameter `expand`). */
  expand?: ((documents: Document[]) => Promise<Document[]>) | undefined
  /** csv: texts that a spreadsheet would run as a formula get a leading `'` (`EXPORT_CSV_ESCAPE_FORMULAS`, 2.5.0). */
  escapeFormulas?: boolean | undefined
  /**
   * `EXPORT_MAX_DOCUMENTS` when it cuts the export (2.6.0): the cursor reads one document more, the stream stops at the cap and the end
   * marker says `capped` when there was more.
   */
  cap?: number | undefined
}

/** The documents of the cursor up to `cap`; `onCapped` when there is one more. */
async function* upTo(cursor: FindCursor<Document>, cap: number | undefined, onCapped: () => void): AsyncGenerator<Document> {
  let count = 0
  for await (const document of cursor) {
    if (cap !== undefined && count >= cap) {
      onCapped()
      return
    }
    count++
    yield document
  }
}

/** A byte stream of the export; the cursor is closed when the stream ends, fails or the client is gone. */
export function exportStream(cursor: FindCursor<Document>, format: ExportFormat, columns: string[], options: ExportStreamOptions = {}): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  let count = 0
  let capped = false
  async function* counted(): AsyncGenerator<Record<string, unknown>> {
    for await (const document of converted(upTo(cursor, options.cap, () => (capped = true)), options.mode, options.secrets, options.expand, options.hidden)) {
      count++
      yield document
    }
  }
  const pieces = renderExport(format, counted(), columns, options.escapeFormulas ?? false)
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await pieces.next()
        if (done) {
          if (options.trailer) {
            const marker = endMarker(format, count, capped)
            if (marker) {
              controller.enqueue(encoder.encode(marker))
            }
          }
          controller.close()
          await cursor.close()
        }
        else {
          controller.enqueue(encoder.encode(value))
        }
      }
      catch (error) {
        // the status is 200 by then: a failure ends the stream, with trailer=true with an error line
        await cursor.close().catch(() => {})
        if (options.trailer) {
          const marker = errorMarker(format, error)
          if (marker) {
            controller.enqueue(encoder.encode(marker))
          }
          controller.close()
        }
        else {
          controller.error(error)
        }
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
