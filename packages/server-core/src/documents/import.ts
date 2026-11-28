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
  /** The ids of the documents that were stored, for the events of the caller. */
  storedIds: string[] = []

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

/** Stores a batch of numbered lines and adds the result to the state. */
export async function importBatch(collection: Collection, batch: Array<[number, ParsedLine]>, state: ImportState): Promise<void> {
  const parseErrors = batch.flatMap(([, entry]) => ('error' in entry ? [entry.error] : []))
  const valid = batch.flatMap(([number, entry]): Array<[number, Document]> => ('document' in entry ? [[number, entry.document]] : []))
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
  const stored = valid.filter(([number]) => !failedLines.has(number)).map(([, document]) => idToString(document._id))
  const errors = [...parseErrors, ...databaseErrors].sort((a, b) => a.index - b.index)
  state.read += batch.length
  state.inserted += stored.length
  state.failed += errors.length
  state.storedIds.push(...stored)
  state.addErrors(errors)
}

/**
 * Imports the lines of a body stream: LF or CRLF, blank lines are counted but skipped, the last line needs no line break. More than
 * `maxBytes` is 413; what was stored before stays stored.
 */
export async function importStream(collection: Collection, body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<ImportState> {
  const state = new ImportState()
  if (!body) {
    return state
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
      await importBatch(collection, full, state)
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
        throw new MongocampError('the body of the request is greater than IMPORT_MAX_BYTES', 413)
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
      await importBatch(collection, batch, state)
    }
    return state
  }
  finally {
    if (!finished) {
      // the rest of the body is not read
      await reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }
}
