import { Decimal128, Int32, Long, ObjectId } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { csvCell, csvHeader, endMarker, errorMarker, exportStream, ExportFormats, parseExportFormat, renderExport } from '../src/documents/export'
import type { InsertError } from '../src/documents/import'
import { ImportState, MaxReportedErrors, parseLine } from '../src/documents/import'
import { MongocampError } from '../src/http/errors'

// ported from mongocamp-server `service/DocumentExportServiceSuite.scala` and `service/DocumentImportServiceSuite.scala`

async function run(format: 'ndjson' | 'json' | 'csv', documents: Record<string, unknown>[], columns: string[] = []): Promise<string> {
  async function* source() {
    yield* documents
  }
  let text = ''
  for await (const piece of renderExport(format, source(), columns)) {
    text += piece
  }
  return text
}

const documents = [{ a: 1, b: 'x' }, { a: 2, b: 'y' }]

describe('export', () => {
  it('finds the formats by name, another is a bad request', () => {
    expect(parseExportFormat('csv')).toBe('csv')
    expect(parseExportFormat(' JSON ')).toBe('json')
    expect(parseExportFormat(null)).toBe('ndjson')
    expect(ExportFormats).toEqual(['ndjson', 'json', 'csv'])
    expect(() => parseExportFormat('xml')).toThrow(MongocampError)
  })

  it('writes ndjson with one document per line', async () => {
    expect(await run('ndjson', documents)).toBe('{"a":1,"b":"x"}\n{"a":2,"b":"y"}\n')
    expect(await run('ndjson', [])).toBe('')
  })

  it('writes json as one array, also without a document', async () => {
    expect(await run('json', documents)).toBe('[{"a":1,"b":"x"},{"a":2,"b":"y"}]')
    expect(await run('json', [documents[0]!])).toBe('[{"a":1,"b":"x"}]')
    expect(await run('json', [])).toBe('[]')
  })

  it('writes csv with the header and a line per document in the order of the columns', async () => {
    expect(await run('csv', documents, ['a', 'b'])).toBe('a,b\r\n1,x\r\n2,y\r\n')
    expect(await run('csv', documents, ['b', 'missing', 'a'])).toBe('b,missing,a\r\nx,,1\r\ny,,2\r\n')
    expect(await run('csv', [], ['a', 'b'])).toBe('a,b\r\n')
  })

  it('quotes a cell with a comma, a quote or a line break', () => {
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"')
    expect(csvCell('line1\r\nline2')).toBe('"line1\r\nline2"')
    expect(csvCell(' spaces ')).toBe(' spaces ')
  })

  it('writes null as empty, numbers and booleans as they are, objects and lists as JSON', () => {
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(42)).toBe('42')
    expect(csvCell(1.5)).toBe('1.5')
    expect(csvCell(true)).toBe('true')
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"')
    expect(csvCell([1, 2])).toBe('"[1,2]"')
    expect(csvHeader(['id', 'full name', 'a,b'])).toBe('id,full name,"a,b"\r\n')
    // 2.5.0: EXPORT_CSV_ESCAPE_FORMULAS — off by default, on: a leading quote for texts a spreadsheet would run as a formula
    expect(csvCell('=HYPERLINK("x")')).toBe('"=HYPERLINK(""x"")"')
    for (const formula of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) {
      expect(csvCell(formula, true), formula).toMatch(/^"?'/)
    }
    expect(csvCell('=1+1', true)).toBe('\'=1+1')
    expect(csvCell('plain - text', true)).toBe('plain - text')
    expect(csvCell(-5, true)).toBe('-5')
    expect(csvHeader(['=a', 'b'], true)).toBe('\'=a,b\r\n')
  })
})

function document(line: string): Record<string, unknown> {
  const parsed = parseLine(1, line)
  if ('error' in parsed) {
    throw new Error(parsed.error.message)
  }
  return parsed.document
}

function error(number: number, line: string): InsertError {
  const parsed = parseLine(number, line)
  if (!('error' in parsed)) {
    throw new Error(`no error for ${line}`)
  }
  return parsed.error
}

describe('end marker of trailer=true (2.1.0)', () => {
  it('writes the end and the error line per format', () => {
    expect(endMarker('ndjson', 3)).toBe('{"$end":true,"count":3}\n')
    expect(endMarker('csv', 3)).toBe('# end 3\r\n')
    expect(endMarker('json', 3)).toBe('')
    expect(endMarker('ndjson', 3, true)).toBe('{"$end":true,"count":3,"capped":true}\n')
    expect(endMarker('csv', 3, true)).toBe('# end 3 capped\r\n')
    expect(errorMarker('ndjson', new Error('lost'))).toBe('{"$error":"lost"}\n')
    expect(errorMarker('csv', new Error('a\nb'))).toBe('# error a b\r\n')
    expect(errorMarker('json', new Error('lost'))).toBe('')
  })

  it('ends a failing stream with the error line instead of breaking it off', async () => {
    let calls = 0
    const failing = {
      async* [Symbol.asyncIterator]() {
        yield { _id: 'a' }
        calls++
        throw new Error('connection lost')
      },
      close: async () => {},
    }
    const stream = exportStream(failing as never, 'ndjson', [], { mode: 'plain', trailer: true })
    const text = await new Response(stream).text()
    expect(text).toBe('{"_id":"a"}\n{"$error":"connection lost"}\n')
    expect(calls).toBe(1)
    const broken = exportStream({ ...failing, [Symbol.asyncIterator]: failing[Symbol.asyncIterator] } as never, 'ndjson', [], { mode: 'plain' })
    await expect(new Response(broken).text()).rejects.toThrow()
  })
})

describe('import', () => {
  it('reads a line as document, a document without id gets one, numbers are 64 bit', () => {
    const withId = document('{"_id": "a", "n": 1}')
    expect(withId._id).toBe('a')
    expect(withId.n).toEqual(Long.fromNumber(1))
    expect(document('{"n": 1}')._id).toBeInstanceOf(ObjectId)
  })

  it('reads the values like the body of an insert: wrappers, dates and the text marker', () => {
    const doc = document('{"_id": {"$numberInt": "7"}, "dec": {"$numberDecimal": "10.25"}, "long": {"$numberLong": "9007199254740993"}, "date": "2024-06-15T12:00:00Z", "text": {"$string": "2024-06-15T12:00:00Z"}, "list": [{"$oid": "507f1f77bcf86cd799439011"}]}')
    expect(doc._id).toEqual(new Int32(7))
    expect(doc.dec).toBeInstanceOf(Decimal128)
    expect(doc.long).toEqual(Long.fromString('9007199254740993'))
    expect(doc.date).toBeInstanceOf(Date)
    expect(doc.text).toBe('2024-06-15T12:00:00Z')
    expect((doc.list as unknown[])[0]).toBeInstanceOf(ObjectId)
  })

  it('names a line that is not a document by its number', () => {
    const notJson = error(7, '{not json')
    expect([notJson.index, notJson.code]).toEqual([7, 4008])
    expect(notJson.message).toContain('not valid JSON')
    expect(error(3, '[1, 2]').message).toBe('the line has to be a JSON object')
    expect(error(4, '"text"').index).toBe(4)
    expect(error(5, '42').index).toBe(5)
    const bad = error(9, '{"n": {"$numberInt": "12.5"}}')
    expect(bad.index).toBe(9)
    expect(bad.message).toContain('$numberInt')
  })

  it('limits the listed errors, not the number of failed lines', () => {
    const errors = Array.from({ length: MaxReportedErrors + 50 }, (_, index) => ({ index: index + 1, code: 4008, message: 'x' }))
    const state = new ImportState()
    state.failed = errors.length
    state.addErrors(errors)
    expect(state.errors).toHaveLength(MaxReportedErrors)
    expect(state.errorsTruncated).toBe(true)
    expect(state.response.failed).toBe(MaxReportedErrors + 50)
    const small = new ImportState()
    small.addErrors(errors.slice(0, 3))
    expect([small.errors.length, small.errorsTruncated]).toEqual([3, false])
  })
})
