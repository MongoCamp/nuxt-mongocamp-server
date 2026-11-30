import type { Collection, Document } from 'mongodb'
import { MongoBulkWriteError, ObjectId } from 'mongodb'
import { decodeAny, parseJson } from '../bson/json'
import { convertFields, isPlainObject } from '../bson/request'
import { idToString } from '../bson/response'
import { removeInternalNames } from '../http/database-errors'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'

/**
 * The import of documents, one JSON document per line (`DocumentImportService.scala`, `DocumentImportRoutes.scala`). Every line is read like
 * the body of an insert, the documents are stored in unordered batches, so a line that cannot be stored does not stop the others. The body
 * is read as a stream: the next bytes are read when the batch before is stored.
 *
 * Since 2.0.0 an import that is aborted (body too big, a line too long, a database or connection error) stores nothing: the documents
 * stored before the abort are deleted again (compensation). Lines that cannot be stored (invalid JSON, duplicate key, validator) do not
 * abort the import, they are reported in `errors`. No transaction: MongoDB aborts a transaction at the first write error, also in an
 * unordered insert, so one duplicate line would end the whole import instead of being reported.
 */

export const BatchSize = 1000
export const MaxReportedErrors = 1000
/** The longest line, a document in the database has at most 16 MB. */
export const MaxLineBytes = 17 * 1024 * 1024

export interface InsertError {
  index: number
  code: number
  message: string
}

export interface ImportResponse {
  read: number
  inserted: number
  failed: number
  errors: InsertError[]
  errorsTruncated: boolean
}

export class ImportState {
  read = 0
  inserted = 0
  failed = 0
  errors: InsertError[] = []
  errorsTruncated = false
  /** The ids of the documents that were stored, as stored (for the compensation). */
  storedIds: unknown[] = []

  /** The ids as text, for the events of the caller. */
  get storedIdTexts(): string[] {
    return this.storedIds.map(idToString)
  }

  addErrors(errors: InsertError[]): void {
    const room = MaxReportedErrors - this.errors.length
    this.errors.push(...errors.slice(0, Math.max(room, 0)))
    this.errorsTruncated ||= errors.length > room
  }

  get response(): ImportResponse {
    return { read: this.read, inserted: this.inserted, failed: this.failed, errors: this.errors, errorsTruncated: this.errorsTruncated }
  }
}

function lineError(number: number, message: string): InsertError {
  return { index: number, code: ErrorCodes.invalidImportLine, message }
}

export type ParsedLine = { document: Document } | { error: InsertError }

/** The document of a line; a document without `_id` gets an ObjectId here, so the ids of what was stored are known. */
export function parseLine(number: number, text: string): ParsedLine {
  let json: unknown
  try {
    json = parseJson(text)
  }
  catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 160)
    return { error: lineError(number, `the line is not valid JSON: ${reason}`) }
  }
  if (!isPlainObject(json)) {
    return { error: lineError(number, 'the line has to be a JSON object') }
  }
  try {
    const document = convertFields(decodeAny(json) as Record<string, unknown>)
    return { document: '_id' in document ? document : { _id: new ObjectId(), ...document } }
  }
  catch (error) {
    if (error instanceof MongocampError) {
      return { error: lineError(number, error.message) }
    }
    throw error
  }
}

/**
 * Changes the valid documents of a batch before they are stored (the before-hooks of the server), keeping their number and order; throwing
 * aborts the import.
 */
export type BeforeBatch = (documents: Document[], lines: number[]) => Promise<Document[]>

/** Stores a batch of numbered lines and adds the result to the state. */
export async function importBatch(collection: Collection, batch: Array<[number, ParsedLine]>, state: ImportState, beforeBatch?: BeforeBatch): Promise<void> {
  const parseErrors = batch.flatMap(([, entry]) => ('error' in entry ? [entry.error] : []))
  let valid = batch.flatMap(([number, entry]): Array<[number, Document]> => ('document' in entry ? [[number, entry.document]] : []))
  if (beforeBatch !== undefined && valid.length > 0) {
    const changed = await beforeBatch(valid.map(([, document]) => document), valid.map(([number]) => number))
    valid = valid.map(([number], index) => [number, changed[index]!])
  }
  const databaseErrors: InsertError[] = []
  if (valid.length > 0) {
    try {
      await collection.insertMany(valid.map(([, document]) => document), { ordered: false })
    }
    catch (error) {
      const writeErrors = error instanceof MongoBulkWriteError ? (Array.isArray(error.writeErrors) ? error.writeErrors : [error.writeErrors]) : []
      if (writeErrors.length === 0) {
        throw error
      }
      for (const writeError of writeErrors) {
        const index = Number(writeError.index)
        databaseErrors.push({ index: valid[index]![0], code: Number(writeError.code), message: removeInternalNames(writeError.errmsg ?? '') })
      }
    }
  }
  const failedLines = new Set(databaseErrors.map(error => error.index))
  const stored = valid.filter(([number]) => !failedLines.has(number)).map(([, document]) => document._id as unknown)
  const errors = [...parseErrors, ...databaseErrors].sort((a, b) => a.index - b.index)
  state.read += batch.length
  state.inserted += stored.length
  state.failed += errors.length
  state.storedIds.push(...stored)
  state.addErrors(errors)
}

/** Deletes the documents of an aborted import, in batches; the number deleted. */
export async function compensate(collection: Collection, ids: unknown[]): Promise<number> {
  let deleted = 0
  for (let start = 0; start < ids.length; start += BatchSize) {
    deleted += (await collection.deleteMany({ _id: { $in: ids.slice(start, start + BatchSize) } } as Document)).deletedCount
  }
  return deleted
}

/** The error of an aborted import with what was done about the documents stored before, in `additionalInfo`. */
function abortError(error: unknown, info: string): unknown {
  if (error instanceof MongocampError) {
    return new MongocampError(error.message, error.status, error.code, [error.additionalInfo, info].filter(part => part !== '').join('; '))
  }
  return error
}

/**
 * Imports the lines of a body stream: LF or CRLF, blank lines are counted but skipped, the last line needs no line break. More than
 * `maxBytes` is 413. An abort stores nothing: the documents stored before are deleted.
 */
export async function importStream(collection: Collection, body: ReadableStream<Uint8Array> | null, maxBytes: number, beforeBatch?: BeforeBatch): Promise<ImportState> {
  const state = new ImportState()
  try {
    await readLines(collection, body, maxBytes, state, beforeBatch)
    return state
  }
  catch (error) {
    if (state.storedIds.length === 0) {
      throw error
    }
    const stored = state.storedIds.length
    const deleted = await compensate(collection, state.storedIds).catch(() => -1)
    throw abortError(error, deleted === stored
      ? `the import was rolled back, the ${stored} documents stored before were deleted`
      : `the import was aborted, deleting the ${stored} documents stored before failed (${Math.max(deleted, 0)} deleted)`)
  }
}

async function readLines(collection: Collection, body: ReadableStream<Uint8Array> | null, maxBytes: number, state: ImportState, beforeBatch?: BeforeBatch): Promise<void> {
  if (!body) {
    return
  }
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  let bytes = 0
  let lineNumber = 0
  let batch: Array<[number, ParsedLine]> = []

  const takeLine = async (rawLine: string) => {
    lineNumber += 1
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line.trim() === '') {
      return
    }
    batch.push([lineNumber, parseLine(lineNumber, line)])
    if (batch.length >= BatchSize) {
      const full = batch
      batch = []
      await importBatch(collection, full, state, beforeBatch)
    }
  }

  let finished = false
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        finished = true
        break
      }
      bytes += value.byteLength
      if (bytes > maxBytes) {
        throw new MongocampError('the body of the request is greater than IMPORT_MAX_BYTES', 413, ErrorCodes.importTooLarge)
      }
      pending += decoder.decode(value, { stream: true })
      let newline = pending.indexOf('\n')
      while (newline >= 0) {
        const line = pending.slice(0, newline)
        pending = pending.slice(newline + 1)
        await takeLine(line)
        newline = pending.indexOf('\n')
      }
      if (Buffer.byteLength(pending) > MaxLineBytes) {
        throw MongocampError.badRequest(`a line is longer than ${MaxLineBytes} bytes`)
      }
    }
    pending += decoder.decode()
    if (pending !== '') {
      await takeLine(pending)
    }
    if (batch.length > 0) {
      await importBatch(collection, batch, state, beforeBatch)
    }
  }
  finally {
    if (!finished) {
      // the rest of the body is not read
      await reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }
}
