import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { isInProcess, loginToken, startExtraServer, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/DocumentExportSuite.scala` and `tests/DocumentImportSuite.scala`

const suffix = randomBytes(3).toString('hex')
let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

async function download(collection: string, query = '', token = adminToken) {
  const response = await fetch(`${target().baseUrl}${documentsPath(collection, `/export${query ? `?${query}` : ''}`)}`, { headers: { Authorization: `Bearer ${token}` } })
  return { status: response.status, body: await response.text(), headers: response.headers }
}

const lines = (text: string) => text.split('\n').filter(line => line !== '')

describe('export (DocumentExportSuite)', () => {
  const collection = `exportTest_${suffix}`

  beforeAll(async () => {
    await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), Array.from({ length: 1000 }, (_, index) => {
      const i = index + 1
      return { i, name: `doc${i}`, group: i % 4 === 0 ? 'a' : 'b', when: { $date: 1718452800000 } }
    }))
    await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), [
      { i: 1001, name: 'with, comma', group: 'c' },
      { i: 1002, name: 'with "quote"', group: 'c' },
      { i: 1003, name: 'two\nlines', group: 'c', nested: { x: 1 } },
    ])
  })

  it('writes ndjson by default with a file name for the download', async () => {
    const response = await download(collection)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${collection}.ndjson"`)
    const documents = lines(response.body).map(line => JSON.parse(line) as { i: number })
    expect(documents).toHaveLength(1003)
    expect(new Set(documents.map(document => document.i)).size).toBe(1003)
  })

  it('writes json as one array', async () => {
    const response = await download(collection, 'format=json')
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${collection}.json"`)
    expect(JSON.parse(response.body)).toHaveLength(1003)
  })

  it('writes csv with the columns of the projection, quoting what needs it', async () => {
    const response = await download(collection, 'format=csv&projection=i&projection=name&projection=nested&filter=group:c&sort=i')
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${collection}.csv"`)
    expect(response.body).toBe('i,name,nested\r\n1001,"with, comma",\r\n1002,"with ""quote""",\r\n1003,"two\nlines","{""x"":1}"\r\n')
  })

  it('writes csv without a projection with the fields of the documents, the id first', async () => {
    const response = await download(collection, 'format=csv&filter=group:a&limit=2&sort=i')
    const header = response.body.split('\r\n')[0]!.split(',')
    expect(header[0]).toBe('_id')
    expect(new Set(header)).toEqual(new Set(['_id', 'i', 'name', 'group', 'when', 'nested']))
    expect(response.body.split('\r\n')).toHaveLength(4)
  })

  it('filters, sorts, limits and projects like the list', async () => {
    expect(lines((await download(collection, 'filter=group:a')).body)).toHaveLength(250)
    expect(lines((await download(collection, 'sort=-i&limit=3')).body).map(line => JSON.parse(line).i)).toEqual([1003, 1002, 1001])
    expect(Object.keys(JSON.parse(lines((await download(collection, 'projection=name&limit=1&sort=i')).body)[0]!)).sort()).toEqual(['_id', 'name'])
  })

  it('writes relaxed Extended JSON by default, csv plain (2.0.0)', async () => {
    const document = JSON.parse(lines((await download(collection, 'filter=name:doc7&limit=1')).body)[0]!)
    expect(document._id.$oid).toMatch(/^[0-9a-f]{24}$/)
    expect(document.when).toEqual({ $date: '2024-06-15T12:00:00Z' })
    expect(document.i).toBe(7)
    const csv = (await download(collection, 'format=csv&projection=_id&projection=when&filter=name:doc7')).body.split('\r\n')[1]!
    expect(csv).toMatch(/^[0-9a-f]{24},2024-06-15T12:00:00Z$/)
    const plain = JSON.parse(lines((await download(collection, 'filter=name:doc7&limit=1&extendedJson=plain')).body)[0]!)
    expect(plain.when).toBe('2024-06-15T12:00:00Z')
    expect(plain._id).toMatch(/^[0-9a-f]{24}$/)
  })

  it('writes the types of the values with extendedJson', async () => {
    const document = JSON.parse(lines((await download(collection, 'format=ndjson&extendedJson=canonical&filter=name:doc7&limit=1')).body)[0]!)
    expect(document.i).toEqual({ $numberLong: '7' })
    expect(document._id.$oid).toMatch(/^[0-9a-f]{24}$/)
    expect(document.when).toEqual({ $date: { $numberLong: '1718452800000' } })
  })

  it('refuses a bad format, filter, limit or extendedJson with 400', async () => {
    for (const query of ['format=xml', 'filter=name:(', 'limit=0', 'extendedJson=x']) {
      expect((await download(collection, query)).status, query).toBe(400)
    }
  })

  it('gives an empty answer for an empty or missing collection in every format', async () => {
    const empty = `exportEmpty_${suffix}`
    expect((await download(empty, 'format=ndjson')).body).toBe('')
    expect((await download(empty, 'format=json')).body).toBe('[]')
    expect((await download(empty, 'format=csv&projection=a')).body).toBe('a\r\n')
  })

  it('exports a big collection completely', async () => {
    const big = `exportBig_${suffix}`
    for (let part = 0; part < 20; part += 1) {
      await call(adminToken, 'PUT', documentsPath(big, '/many/insert'), Array.from({ length: 1000 }, (_, i) => ({ n: part * 1000 + i + 1, text: 'x'.repeat(200) })))
    }
    expect(lines((await download(big)).body)).toHaveLength(20000)
    expect(lines((await download(big, 'format=csv&projection=n')).body.replaceAll('\r\n', '\n'))).toHaveLength(20001)
  }, 60_000)

  it('needs the read grant', async () => {
    expect([401, 403]).toContain((await download('pokemon', '', userToken)).status)
    expect((await download('accounts', 'limit=1', userToken)).status).toBe(200)
  })
})

describe('import (DocumentImportSuite)', () => {
  const collection = `importTarget_${suffix}`
  const importLines = async (body: string, token = adminToken, name = collection, baseUrl = target().baseUrl) => {
    const response = await fetch(`${baseUrl}${documentsPath(name, '/import')}`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'content-type': 'application/x-ndjson' },
      body,
    })
    const text = await response.text()
    return { status: response.status, body: text.startsWith('{') ? JSON.parse(text) : text }
  }
  const numbers = (body: { read: number, inserted: number, failed: number }) => [body.read, body.inserted, body.failed]
  const count = async (name = collection) => (await call(adminToken, 'GET', documentsPath(name, '/count'))).body.count as number

  it('stores the lines of the body', async () => {
    const response = await importLines('{"_id": "a", "n": 1}\n{"_id": "b", "n": 2}\n{"_id": "c", "n": 3}\n')
    expect(response.status).toBe(200)
    expect(numbers(response.body)).toEqual([3, 3, 0])
    expect(response.body.errors).toEqual([])
    expect(await count()).toBe(3)
  })

  it('skips blank lines, reads LF and CRLF and a last line without a break, counts the blank lines', async () => {
    const response = await importLines('{"_id": "d"}\r\n\r\n   \n{"_id": "e"}\r\n{broken\n{"_id": "f"}')
    expect(numbers(response.body)).toEqual([4, 3, 1])
    expect(response.body.errors[0]).toMatchObject({ index: 5, code: 4008 })
    expect(await count()).toBe(6)
  })

  it('keeps going after a line that cannot be stored and names it by its line', async () => {
    const body = ['{"_id": "a", "again": true}', '{"_id": "g"}', '[1]', '{"_id": "h", "n": {"$numberInt": "1.5"}}', '{"_id": "b"}', '{"_id": "i"}'].join('\n')
    const response = await importLines(body)
    expect(numbers(response.body)).toEqual([6, 2, 4])
    const errors = response.body.errors as Array<{ index: number, code: number, message: string }>
    expect(errors.map(error => error.index)).toEqual([1, 3, 4, 5])
    expect(errors.find(error => error.index === 1)?.code).toBe(11000)
    expect(errors.find(error => error.index === 3)?.code).toBe(4008)
    expect(errors[0]!.message).not.toContain(collection)
    expect(errors[0]!.message).not.toContain('dup key')
    expect(await count()).toBe(8)
  })

  it('reads the values like an insert and gives a document without id one', async () => {
    const line = '{"_id": "typed", "int": {"$numberInt": "5"}, "dec": {"$numberDecimal": "10.25"}, "when": "2024-06-15T12:00:00Z", "asText": {"$string": "2024-06-15T12:00:00Z"}}'
    expect(numbers((await importLines(line)).body)).toEqual([1, 1, 0])
    if (isInProcess()) {
      const stored = await withDatabase(db => db.collection(collection).findOne({ _id: 'typed' as never }, { promoteValues: false }))
      expect([stored!.int?._bsontype, stored!.dec?._bsontype, stored!.when instanceof Date, typeof stored!.asText]).toEqual(['Int32', 'Decimal128', true, 'string'])
    }
    const before = await count()
    expect(numbers((await importLines('{"n": 1}\n{"n": 2}')).body)).toEqual([2, 2, 0])
    expect(await count()).toBe(before + 2)
    expect(numbers((await importLines('')).body)).toEqual([0, 0, 0])
  })

  it.runIf(isInProcess())('imports what the export writes with the same types', async () => {
    const source = `importRoundTripSource_${suffix}`
    const roundTarget = `importRoundTripTarget_${suffix}`
    await call(adminToken, 'PUT', documentsPath(source, '/many/insert'), '[{"_id": "r1", "n": {"$numberInt": "5"}, "big": 9007199254740993, "d": 1.5, "when": {"$date": 1718452800000}, "text": "plain"}, {"_id": "r2", "list": [1, 2], "nested": {"x": 1}}]')
    const exported = (await download(source, 'extendedJson=canonical')).body
    // the default export (relaxed) imports back with ids, dates and big numbers; whole numbers become Int64 like every JSON number
    const relaxedTarget = `importRoundTripRelaxed_${suffix}`
    expect(numbers((await importLines((await download(source)).body, adminToken, relaxedTarget)).body)).toEqual([2, 2, 0])
    const relaxedCopy = await withDatabase(db => db.collection(relaxedTarget).findOne({ _id: 'r1' as never }, { promoteValues: false }))
    expect(relaxedCopy!.when).toEqual(new Date(1718452800000))
    expect(String(relaxedCopy!.big)).toBe('9007199254740993')
    const response = await importLines(exported, adminToken, roundTarget)
    expect(numbers(response.body)).toEqual([2, 2, 0])
    for (const id of ['r1', 'r2']) {
      const [original, copy] = await withDatabase(async db => [
        await db.collection(source).findOne({ _id: id as never }, { promoteValues: false }),
        await db.collection(roundTarget).findOne({ _id: id as never }, { promoteValues: false }),
      ])
      expect(copy).toEqual(original)
    }
  })

  it('imports a body greater than 8 MB in many batches', async () => {
    const line = (n: number) => `{"n": ${n}, ${Array.from({ length: 20 }, (_, i) => `"f${i + 1}": "${'x'.repeat(20)}"`).join(', ')}}`
    const body = Array.from({ length: 30000 }, (_, index) => line(index + 1)).join('\n')
    expect(body.length).toBeGreaterThan(12 * 1024 * 1024)
    const before = await count()
    const response = await importLines(body)
    expect(response.status).toBe(200)
    expect(numbers(response.body)).toEqual([30000, 30000, 0])
    expect(await count()).toBe(before + 30000)
  }, 120_000)

  it.runIf(isInProcess())('limits the size of the body by IMPORT_MAX_BYTES with 413', async () => {
    const server = await startExtraServer({ IMPORT_MAX_BYTES: 2000 })
    try {
      const token = await loginToken(target().admin, server.baseUrl)
      const big = Array.from({ length: 200 }, (_, index) => `{"n": ${index + 1}, "text": "${'y'.repeat(50)}"}`).join('\n')
      expect(big.length).toBeGreaterThan(2000)
      const name = `importLimit_${suffix}`
      const refused = await importLines(big, token, name, server.baseUrl)
      expect(refused.status).toBe(413)
      expect(refused.body.code).toBe(4133)
      // a chunked body without a length is cut off at the limit too
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(big))
          controller.close()
        },
      })
      const chunked = await fetch(`${server.baseUrl}${documentsPath(name, '/import')}`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'content-type': 'application/x-ndjson' },
        body: stream,
        duplex: 'half',
      } as RequestInit)
      expect(chunked.status).toBe(413)
      expect((await importLines('{"_id": "limitOk"}', token, name, server.baseUrl)).status).toBe(200)
    }
    finally {
      await server.close()
    }
  })

  it.runIf(isInProcess())('stores nothing when the body grows over IMPORT_MAX_BYTES after several batches (2.0.0)', async () => {
    const block = (from: number, count: number) => `${Array.from({ length: count }, (_, index) => `{"n": ${from + index}}`).join('\n')}\n`
    const blocks = [block(0, 1000), block(1000, 1000), block(2000, 500)]
    const limit = blocks.reduce((sum, text) => sum + Buffer.byteLength(text), 0) + 100
    const server = await startExtraServer({ IMPORT_MAX_BYTES: limit })
    try {
      const token = await loginToken(target().admin, server.baseUrl)
      const name = `importRollback_${suffix}`
      const chunks = [...blocks, 'x'.repeat(500)]
      // one chunk per pull: the server stores the first batches before the body grows over the limit. 3.0.0: a pause between the chunks,
      // otherwise the fetch of Node may send them as one and the limit is hit before a batch was stored (nothing to roll back)
      const stream = new ReadableStream({
        async pull(controller) {
          await new Promise(resolve => setTimeout(resolve, 100))
          const next = chunks.shift()
          if (next === undefined) {
            controller.close()
          }
          else {
            controller.enqueue(new TextEncoder().encode(next))
          }
        },
      })
      const response = await fetch(`${server.baseUrl}${documentsPath(name, '/import')}`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'content-type': 'application/x-ndjson' },
        body: stream,
        duplex: 'half',
      } as RequestInit)
      expect(response.status).toBe(413)
      expect(response.headers.get('x-error-additional-info')).toMatch(/^the import was rolled back, the \d+ documents stored before were deleted$/)
      const counted = await fetch(`${server.baseUrl}${documentsPath(name, '/count')}`, { headers: { Authorization: `Bearer ${token}` } })
      expect((await counted.json()).count).toBe(0)
    }
    finally {
      await server.close()
    }
  })

  it('lists at most 1000 errors, counts all failed lines', async () => {
    const response = await importLines(Array.from({ length: 1500 }, (_, index) => `broken ${index + 1}`).join('\n'))
    expect(numbers(response.body)).toEqual([1500, 0, 1500])
    expect(response.body.errors).toHaveLength(1000)
    expect(response.body.errorsTruncated).toBe(true)
  })

  it('needs the write grant', async () => {
    expect([401, 403]).toContain((await importLines('{"_id": "x"}', userToken, 'deleteTest')).status)
    expect([401, 403]).toContain((await importLines('{"_id": "x"}', userToken, 'pokemon')).status)
    expect((await importLines(`{"_id": "importUserDoc_${suffix}"}`, userToken, 'test')).status).toBe(200)
  })
})
