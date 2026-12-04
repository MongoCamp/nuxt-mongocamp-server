import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { apis, geodata, isInProcess, loginToken, request, startExtraServer, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/DocumentManyFilterSuite.scala`, `DocumentInsertManySuite.scala`, `DocumentCountSuite.scala`,
// `DocumentSearchSuite.scala`, `DocumentDateSuite.scala`, `DocumentExtendedJsonSuite.scala`, `DocumentExtendedJsonReadSuite.scala`,
// `LuceneFilterSuite.scala` and `LuceneFilterLeftoversSuite.scala`

const suffix = randomBytes(3).toString('hex')
let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

const admin = (method: string, path: string, body?: unknown) => call(adminToken, method, path, body)

describe('update and delete many with a Lucene filter (DocumentManyFilterSuite)', () => {
  const collection = `manyFilter_${suffix}`
  const count = async (filter?: string) => (await admin('GET', documentsPath(collection, `/count${filter ? `?filter=${encodeURIComponent(filter)}` : ''}`))).body.count as number

  beforeAll(async () => {
    await admin('PUT', documentsPath(collection, '/many/insert'), Array.from({ length: 10 }, (_, index) => ({ name: `doc${index + 1}`, group: index < 6 ? 'a' : 'b', age: (index + 1) * 10 })))
  })

  it('updates and deletes with a Lucene filter', async () => {
    expect((await admin('PATCH', documentsPath(collection, '/many/update?filter=group:a'), { document: { flag: true }, filter: {} })).body.matchedCount).toBe(6)
    expect(await count('flag:true')).toBe(6)
    expect((await admin('DELETE', documentsPath(collection, `/many/delete?filter=${encodeURIComponent('age:[90 TO 100]')}`), {})).body.deletedCount).toBe(2)
    expect(await count()).toBe(8)
  })

  it('refuses an empty filter, both filters together and an invalid filter', async () => {
    const empty = await admin('DELETE', documentsPath(collection, '/many/delete'), {})
    expect([empty.status, empty.headers.get('x-error-code')]).toEqual([400, '4003'])
    const update = await admin('PATCH', documentsPath(collection, '/many/update?filter=group:b'), { document: { x: 1 }, filter: { group: 'a' } })
    expect([update.status, update.headers.get('x-error-code')]).toEqual([400, '4004'])
    const remove = await admin('DELETE', documentsPath(collection, '/many/delete?filter=group:b'), { group: 'a' })
    expect([remove.status, remove.headers.get('x-error-code')]).toEqual([400, '4004'])
    expect((await admin('DELETE', documentsPath(collection, `/many/delete?filter=${encodeURIComponent('name:(')}`), {})).status).toBe(400)
    expect(await count()).toBe(8)
  })

  it('deletes nothing for a filter that matches nothing, the body filter keeps working', async () => {
    expect((await admin('DELETE', documentsPath(collection, '/many/delete?filter=name:nobody'), {})).body.deletedCount).toBe(0)
    expect((await admin('DELETE', documentsPath(collection, '/many/delete'), { group: 'b' })).body.deletedCount).toBe(2)
    expect(await count()).toBe(6)
  })
})

describe('insert many unordered (DocumentInsertManySuite)', () => {
  const collection = `insertMany_${suffix}`
  const insert = (documents: unknown[], ordered?: boolean, token = adminToken, name = collection) =>
    call(token, 'PUT', documentsPath(name, `/many/insert${ordered === undefined ? '' : `?ordered=${ordered}`}`), documents)
  const count = async () => (await admin('GET', documentsPath(collection, '/count'))).body.count as number

  beforeAll(async () => {
    await insert([{ _id: 'd1', v: 0 }, { _id: 'd3', v: 0 }])
  })

  it('stops ordered at the first duplicate, the documents before it are stored', async () => {
    expect((await insert([{ _id: 'o1' }, { _id: 'd1' }, { _id: 'o3' }])).status).toBe(409)
    expect(await count()).toBe(3)
  })

  it('stores unordered what can be stored and reports the others without internal names', async () => {
    const response = await insert([{ _id: 'u1' }, { _id: 'd1' }, { _id: 'u3' }, { _id: 'd3' }, { _id: 'u5' }], false)
    expect(response.status).toBe(200)
    expect(new Set(response.body.insertedIds)).toEqual(new Set(['u1', 'u3', 'u5']))
    expect(response.body.insertedCount).toBe(3)
    expect(response.body.errors.map((error: { index: number, code: number }) => [error.index, error.code])).toEqual([[1, 11000], [3, 11000]])
    const message = response.body.errors[0].message as string
    expect(message.trim()).not.toBe('')
    expect(message).not.toContain(collection)
    expect(message).not.toContain('dup key')
    expect(await count()).toBe(6)
  })

  it('gives documents without id an ObjectId and lists the stored ones', async () => {
    const response = await insert([{ v: 4 }, { _id: 'd1' }, { v: 4 }], false)
    expect(response.body.insertedIds).toHaveLength(2)
    expect(response.body.insertedIds.every((id: string) => /^[0-9a-f]{24}$/.test(id))).toBe(true)
    expect(response.body.errors.map((error: { index: number }) => error.index)).toEqual([1])
    for (const id of response.body.insertedIds) {
      expect((await admin('GET', documentsPath(collection, `/${id}`))).status).toBe(200)
    }
  })

  it('answers without errors, with the count, and refuses an empty list and a missing grant', async () => {
    expect((await insert([{ v: 5 }, { v: 5 }], false)).body).toMatchObject({ insertedCount: 2, errors: [] })
    expect((await insert([{ v: 6 }], true)).body).toMatchObject({ insertedCount: 1, errors: [] })
    expect((await insert([], false)).status).toBe(400)
    expect((await insert([])).status).toBe(400)
    expect([401, 403]).toContain((await insert([{ v: 7 }], false, userToken, geodata('locations'))).status)
  })
})

describe('count (DocumentCountSuite)', () => {
  const collection = `count_${suffix}`
  const count = (filter?: string, token = adminToken, name = collection) =>
    call(token, 'GET', documentsPath(name, `/count${filter ? `?filter=${encodeURIComponent(filter)}` : ''}`))

  beforeAll(async () => {
    await admin('PUT', documentsPath(collection, '/many/insert'), [{ _id: 'count', name: 'literal id', age: 10 }, ...['a', 'b', 'c', 'd'].map((name, index) => ({ name, age: (index + 2) * 10 }))])
  })

  it('counts all documents and the ones of a filter', async () => {
    expect((await count()).body).toEqual({ count: 5 })
    expect((await count('name:a')).body.count).toBe(1)
    expect((await count('age:[20 TO 40]')).body.count).toBe(3)
    expect((await count('name:nobody')).body.count).toBe(0)
    expect((await count('name:(')).status).toBe(400)
  })

  it('reaches a document with the id count by a filter, the path count is the count route', async () => {
    expect((await admin('GET', documentsPath(collection, '?filter=_id:count'))).body.map((document: Record<string, unknown>) => document.name)).toEqual(['literal id'])
    expect((await admin('GET', documentsPath(collection, '/count'))).body).toEqual({ count: 5 })
  })

  it('needs the read grant', async () => {
    expect([401, 403]).toContain((await count(undefined, userToken, 'other')).status)
    expect((await count(undefined, userToken, 'accounts')).status).toBe(200)
  })
})

describe('search with the parameters in the body (DocumentSearchSuite)', () => {
  const collection = `search_${suffix}`
  const search = (body: unknown, query = '?rowsPerPage=100&page=1', token = adminToken, name = collection) => call(token, 'POST', documentsPath(name, `/search${query}`), body)
  const list = (query: string) => admin('GET', documentsPath(collection, query))
  const pagination = ['x-pagination-count-rows', 'x-pagination-rows-per-page', 'x-pagination-current-page', 'x-pagination-count-pages']

  beforeAll(async () => {
    await admin('PUT', documentsPath(collection, '/many/insert'), Array.from({ length: 30 }, (_, index) => ({ name: `doc${index + 1}`, group: (index + 1) % 3 === 0 ? 'a' : 'b', age: index + 1 })))
  })

  it('answers like the list with query parameters', async () => {
    const cases: Array<[string | undefined, string[], string[]]> = [
      ['group:a', [], []],
      ['age:[10 TO 20]', ['-age'], ['name', 'age']],
      ['group:b AND age:[1 TO 9]', ['age'], []],
      [undefined, ['-age'], ['name']],
    ]
    for (const [filter, sort, projection] of cases) {
      const query = new URLSearchParams({ rowsPerPage: '100', page: '1' })
      if (filter) {
        query.set('filter', filter)
      }
      sort.forEach(entry => query.append('sort', entry))
      projection.forEach(entry => query.append('projection', entry))
      const viaList = await list(`?${query}`)
      const viaSearch = await search({ filter, sort, projection })
      expect(viaSearch.body, String(filter)).toEqual(viaList.body)
      expect(pagination.map(name => viaSearch.headers.get(name))).toEqual(pagination.map(name => viaList.headers.get(name)))
    }
  })

  it('pages, takes a filter longer than a URL, and lists all for a blank filter', async () => {
    const paged = await search({ sort: ['age'] }, '?rowsPerPage=10&page=2')
    expect(paged.body.map((document: Record<string, unknown>) => document.age)).toEqual(Array.from({ length: 10 }, (_, index) => index + 11))
    expect(paged.headers.get('x-pagination-count-rows')).toBe('30')
    const filter = `(${Array.from({ length: 400 }, (_, index) => `name:nobody${index + 1}`).join(' OR ')}) OR group:a`
    expect(filter.length).toBeGreaterThan(2500)
    expect((await search({ filter })).body).toHaveLength(10)
    expect((await search({ filter: '  ' })).headers.get('x-pagination-count-rows')).toBe('30')
  })

  it('answers an invalid filter with 400 / 4001 and the reason', async () => {
    const response = await search({ filter: 'name:(' })
    expect([response.status, response.headers.get('x-error-code')]).toEqual([400, '4001'])
    expect(response.headers.get('x-error-additional-info')?.trim()).not.toBe('')
  })

  it('needs the read grant', async () => {
    expect([401, 403]).toContain((await search({}, '', userToken, 'other')).status)
    expect((await search({}, '', userToken, 'accounts')).status).toBe(200)
  })
})

describe('dates and numbers in bodies (DocumentDateSuite)', () => {
  const collection = `dateRule_${suffix}`
  const dateRange = 'd:[2024-06-01T00:00:00Z TO 2024-06-30T23:59:59.999Z]'
  const keys = async (filter: string) => new Set((await admin('GET', documentsPath(collection, `?rowsPerPage=100&filter=${encodeURIComponent(filter)}`))).body.map((document: Record<string, unknown>) => document.k))
  const rawList = async (filter: string) => {
    const response = await fetch(`${target().baseUrl}${documentsPath(collection, `?filter=${encodeURIComponent(filter)}`)}`, { headers: { Authorization: `Bearer ${adminToken}` } })
    return response.text()
  }

  it('stores full ISO instants as dates, other strings as strings and 64 bit integers exactly', async () => {
    const body = '[{"k":"ms","d":"2024-06-15T12:00:00.000Z"},{"k":"nomillis","d":"2024-06-15T12:00:00Z"},{"k":"offset","d":"2024-06-15T14:00:00+02:00"},'
      + '{"k":"fraction","d":"2024-06-15T12:00:00.5Z"},{"k":"dateonly","d":"2024-06-15"},{"k":"text","d":"not a date"},{"k":"big","n":12345678901234567}]'
    expect((await admin('PUT', documentsPath(collection, '/many/insert'), body)).status).toBe(200)
    expect(await keys(dateRange)).toEqual(new Set(['ms', 'nomillis', 'offset', 'fraction']))
    expect(await rawList('k:dateonly')).toContain('"d":"2024-06-15"')
    // a date is {"$date": ...} in the relaxed default (1.x: the ISO string)
    expect(await rawList('k:nomillis')).toContain('"d":{"$date":"2024-06-15T12:00:00Z"}')
    expect(await rawList('k:big')).toContain('12345678901234567')
  })

  it('reads the Extended JSON wrappers in writes and filters, invalid wrappers are 400', async () => {
    const body = '[{"k":"w1","d":{"$date":"2024-06-16T12:00:00Z"}},{"k":"w2","d":{"$date":1718539200000}},{"k":"w3","d":{"$date":{"$numberLong":"1718539200000"}}},'
      + '{"k":"w4","n":{"$numberLong":"12345678901234567"},"nested":{"list":[{"$date":"2024-06-17T00:00:00Z"}]}}]'
    expect((await admin('PUT', documentsPath(collection, '/many/insert'), body)).status).toBe(200)
    expect([...await keys(dateRange)].filter(key => String(key).startsWith('w'))).toEqual(expect.arrayContaining(['w1', 'w2', 'w3']))
    const w4 = await rawList('k:w4')
    // relaxed: a Long beyond 2^53 as wrapper (a JavaScript client would round the number), the date in the list with its type
    expect(w4).toContain('"n":{"$numberLong":"12345678901234567"}')
    expect(w4).toContain('"list":[{"$date":"2024-06-17T00:00:00Z"}]')
    const found = await admin('POST', documentsPath(collection), '{"filter":{"d":{"$gt":{"$date":"2024-06-16T00:00:00Z"}}},"sort":{},"projection":{}}')
    expect(new Set(found.body.map((document: Record<string, unknown>) => document.k))).toEqual(new Set(['w1', 'w2', 'w3']))
    for (const bad of ['{"k":"bad","d":{"$date":"yesterday"}}', '{"k":"bad","n":{"$numberLong":"abc"}}']) {
      expect((await admin('PUT', documentsPath(collection), bad)).status, bad).toBe(400)
    }
  })
})

describe('Extended JSON in documents (DocumentExtendedJsonSuite, DocumentExtendedJsonReadSuite)', () => {
  const collection = `extendedJson_${suffix}`
  const oid = '507f1f77bcf86cd799439011'
  const typed = `{"_id": {"$oid": "${oid}"}, "int": {"$numberInt": "5"}, "long": {"$numberLong": "9007199254740993"}, "double": {"$numberDouble": "2.0"},
    "decimal": {"$numberDecimal": "10.25"}, "when": {"$date": "2024-06-15T12:00:00Z"}, "text": "plain", "asText": {"$string": "2024-06-15T12:00:00Z"},
    "bin": {"$binary": {"base64": "AQID", "subType": "00"}}, "uuid": {"$uuid": "123e4567-e89b-12d3-a456-426614174000"}, "ts": {"$timestamp": {"t": 1700000000, "i": 3}},
    "re": {"$regularExpression": {"pattern": "^a", "options": "i"}}, "min": {"$minKey": 1}, "nested": {"n": {"$numberInt": "1"}}, "list": [{"$numberInt": "1"}, "a"]}`
  const raw = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${target().baseUrl}${documentsPath(collection, path)}`, { ...init, headers: { 'Authorization': `Bearer ${adminToken}`, 'content-type': 'application/json' } })
    return { status: response.status, text: await response.text() }
  }

  beforeAll(async () => {
    expect((await admin('PUT', documentsPath(collection), typed)).status).toBe(200)
  })

  it.runIf(isInProcess())('stores every wrapper with its BSON type', async () => {
    const stored = await withDatabase(db => db.collection(collection).findOne({}, { promoteValues: false, bsonRegExp: true }))
    const types = Object.fromEntries(Object.entries(stored!).map(([key, value]) => [key, (value as { _bsontype?: string })?._bsontype ?? typeof value]))
    expect(types).toMatchObject({ _id: 'ObjectId', int: 'Int32', long: 'Long', double: 'Double', decimal: 'Decimal128', bin: 'Binary', uuid: 'Binary', ts: 'Timestamp', re: 'BSONRegExp', min: 'MinKey', asText: 'string' })
    expect(stored!.when).toBeInstanceOf(Date)
  })

  it('writes relaxed Extended JSON without the parameter (2.0.0)', async () => {
    const { text } = await raw(`/${oid}`)
    expect(text).toContain(`"_id":{"$oid":"${oid}"}`)
    expect(text).toContain('"int":5')
    expect(text).toContain('"long":{"$numberLong":"9007199254740993"}')
    expect(text).toContain('"decimal":{"$numberDecimal":"10.25"}')
    expect(text).toContain('"when":{"$date":"2024-06-15T12:00:00Z"}')
    expect(text).toContain('"asText":{"$string":"2024-06-15T12:00:00Z"}')
    expect(text).toContain('"re":{"$regularExpression":{"pattern":"^a","options":"i"}}')
  })

  it.runIf(isInProcess())('keeps the types through GET and PUT with the default format', async () => {
    const copy = `${oid.slice(0, -1)}2`
    const read = await admin('GET', documentsPath(collection, `/${oid}`))
    const body = { ...read.body, _id: { $oid: copy } }
    expect((await admin('PUT', documentsPath(collection), body)).status).toBe(200)
    const [original, written] = await withDatabase(db => Promise.all([oid, copy].map(id => db.collection(collection).findOne({ _id: new ObjectId(id) }, { promoteValues: false, bsonRegExp: true }))))
    const typeOf = (value: unknown) => (value as { _bsontype?: string })?._bsontype ?? (value instanceof Date ? 'Date' : typeof value)
    for (const key of ['long', 'decimal', 'when', 'text', 'asText', 'bin', 'uuid', 'ts', 're', 'min']) {
      expect(typeOf(written![key]), key).toBe(typeOf(original![key]))
      expect(JSON.stringify(written![key]), key).toBe(JSON.stringify(original![key]))
    }
    // plain numbers of the relaxed format are read like every JSON number: whole numbers as Int64 (as in 1.x), Int32 and integral
    // doubles do not keep their type (extendedJson=canonical does)
    expect([typeOf(written!.int), typeOf(written!.double)]).toEqual(['Long', 'Long'])
  })

  it('keeps every type through GET and PUT with extendedJson=canonical', async () => {
    const copy = `${oid.slice(0, -1)}3`
    const read = await admin('GET', documentsPath(collection, `/${oid}?extendedJson=canonical`))
    expect((await admin('PUT', documentsPath(collection), { ...read.body, _id: { $oid: copy } })).status).toBe(200)
    const again = await admin('GET', documentsPath(collection, `/${copy}?extendedJson=canonical`))
    expect({ ...again.body, _id: null }).toEqual({ ...read.body, _id: null })
  })

  it('writes the format of 1.x with extendedJson=plain', async () => {
    const { text } = await raw(`/${oid}?extendedJson=plain`)
    expect(text).toContain(`"_id":"${oid}"`)
    expect(text).toContain('"int":5')
    expect(text).toContain('"long":9007199254740993')
    expect(text).toContain('"when":"2024-06-15T12:00:00Z"')
    expect(text).toContain('"asText":"2024-06-15T12:00:00Z"')
  })

  it('writes relaxed and canonical Extended JSON', async () => {
    const relaxed = (await raw(`/${oid}?extendedJson=relaxed`)).text
    for (const part of [`"_id":{"$oid":"${oid}"}`, '"int":5', '"long":{"$numberLong":"9007199254740993"}', '"decimal":{"$numberDecimal":"10.25"}', '"when":{"$date":"2024-06-15T12:00:00Z"}', '"asText":{"$string":"2024-06-15T12:00:00Z"}', '"nested":{"n":1}']) {
      expect(relaxed).toContain(part)
    }
    const canonical = (await raw(`/${oid}?extendedJson=canonical`)).text
    for (const part of ['"int":{"$numberInt":"5"}', '"long":{"$numberLong":"9007199254740993"}', '"double":{"$numberDouble":"2.0"}', '"when":{"$date":{"$numberLong":"1718452800000"}}', '"text":"plain"']) {
      expect(canonical).toContain(part)
    }
  })

  it('has the parameter on the list, the find, the search and the aggregation', async () => {
    expect((await raw('?extendedJson=canonical')).text).toContain('"int":{"$numberInt":"5"}')
    expect((await raw('?extendedJson=relaxed', { method: 'POST', body: '{"filter": {"int": {"$numberInt": "5"}}, "sort": {}, "projection": {}}' })).text).toContain(`{"$oid":"${oid}"}`)
    expect((await raw('/search?extendedJson=canonical', { method: 'POST', body: '{"filter": "text:plain"}' })).text).toContain('{"$numberLong":"9007199254740993"}')
    const aggregate = await call(adminToken, 'POST', `/mongodb/collections/${collection}/aggregate?extendedJson=canonical`, { pipeline: [{ stage: 'project', value: { int: 1 } }], allowDiskUse: false })
    expect(aggregate.body[0].int).toEqual({ $numberInt: '5' })
    const plain = await call(adminToken, 'POST', `/mongodb/collections/${collection}/aggregate`, { pipeline: [{ stage: 'project', value: { int: 1 } }], allowDiskUse: false })
    expect(plain.body[0].int).toBe(5)
  })

  it('refuses another mode with 400', async () => {
    expect((await raw(`/${oid}?extendedJson=legacy`)).status).toBe(400)
    expect((await raw('?extendedJson=x')).status).toBe(400)
  })

  it.runIf(isInProcess())('stores what was read in canonical mode with the same types', async () => {
    const { text } = await raw(`/${oid}?extendedJson=canonical`)
    const copy = text.replace(`{"$oid":"${oid}"}`, '"copyOfTyped"')
    expect((await raw('', { method: 'PUT', body: copy })).status).toBe(200)
    const [original, stored] = await withDatabase(async db => [
      await db.collection(collection).findOne({ _id: new ObjectId(oid) }, { promoteValues: false }),
      await db.collection(collection).findOne({ _id: 'copyOfTyped' as never }, { promoteValues: false }),
    ])
    const { _id: _a, ...originalFields } = original!
    const { _id: _b, ...storedFields } = stored!
    expect(storedFields).toEqual(originalFields)
  })

  it('stores a $string as text, finds it, and refuses a $string that is no text', async () => {
    expect((await raw('', { method: 'PUT', body: '{"_id": "dates", "plainIso": "2024-06-15T12:00:00Z", "wrapped": {"$string": "2024-06-15T12:00:00Z"}}' })).status).toBe(200)
    const found = await call(adminToken, 'POST', documentsPath(collection), '{"filter": {"wrapped": {"$string": "2024-06-15T12:00:00Z"}}, "sort": {}, "projection": {}}')
    expect(found.body.map((document: Record<string, unknown>) => document._id)).toEqual(['dates'])
    expect((await raw('', { method: 'PUT', body: '{"_id": "bad", "v": {"$string": 5}}' })).status).toBe(400)
  })

  it('refuses invalid wrappers with a message that names the wrapper; a map with more keys is no wrapper', async () => {
    for (const document of [{ v: { $numberInt: '12.5' } }, { v: { $oid: 'xyz' } }, { nested: { v: { $timestamp: { t: 1 } } } }, { v: [{ $uuid: 'no' }] }]) {
      const response = await admin('PUT', documentsPath(collection), document)
      expect(response.status).toBe(400)
      expect(response.headers.get('x-error-message')).toContain('$')
    }
    // 3.2.0: it stays a document, whose `$` field name is refused (DOCUMENTS_CHECK_FIELD_NAMES, default on)
    const refused = await admin('PUT', documentsPath(collection), { _id: 'plain', v: { $numberInt: '9', other: 1 } })
    expect(refused.status).toBe(400)
    expect(refused.body).toMatchObject({ issues: [{ path: 'v.$numberInt' }] })
  })
})

describe('Lucene filters on the list (LuceneFilterSuite, LuceneFilterLeftoversSuite)', () => {
  const collection = `lucene_${suffix}`
  const ids = async (filter: string) => {
    const response = await admin('GET', documentsPath(collection, `?rowsPerPage=100&filter=${encodeURIComponent(filter)}`))
    expect(response.status, filter).toBe(200)
    return response.body.map((document: Record<string, unknown>) => String(document.id)).sort()
  }

  beforeAll(async () => {
    await admin('PUT', documentsPath(collection, '/many/insert'), [
      { id: 1, n: 10, city: 'a', word: 'plain' },
      { id: 2, n: 10, city: 'b', word: 'plane' },
      { id: 3, n: 20, city: 'a', word: 'plant' },
      { id: 4, n: 20, city: 'b', word: 'New York' },
      { id: 5, city: 'x:y' },
      { id: 6, city: 'a/b' },
    ])
  })

  it('matches quoted values with a colon or a slash and converts ranges, comparisons and exists', async () => {
    expect(await ids('city:"x:y"')).toEqual(['5'])
    expect(await ids('city:"a/b"')).toEqual(['6'])
    expect(await ids('n:[15 TO *]')).toEqual(['3', '4'])
    expect(await ids('n:>=20')).toEqual(['3', '4'])
    expect(await ids('_exists_:n')).toEqual(['1', '2', '3', '4'])
  })

  it('combines clauses with Lucene\'s boolean rules (2.0.0)', async () => {
    expect(await ids('(n:10 OR n:20) AND city:a')).toEqual(['1', '3'])
    // a negated group is "not both" (the driver negated every term: 4, 5, 6)
    expect(await ids('-(n:10 AND city:a)')).toEqual(['2', '3', '4', '5', '6'])
    // `+n:10 +city:a word:plane`: the optional clause does not count next to required ones (the driver required it too: none)
    expect(await ids('n:10 AND city:a OR word:plane')).toEqual(['1'])
    // `word:plain +n:20 +city:b`
    expect(await ids('word:plain OR n:20 AND city:b')).toEqual(['4'])
    expect(await ids('(n:10 AND city:a) OR word:plane')).toEqual(['1', '2'])
    expect(await ids('-n:10 -city:a')).toEqual(['4', '5', '6'])
    // `city:a -n:10` is "a and not 10" (the driver read it as "a OR NOT 10": 1, 3, 4, 5, 6)
    expect(await ids('city:a -n:10')).toEqual(['3'])
  })

  it('matches numbers by their text with wildcards (2.0.0, the driver matched no number)', async () => {
    expect(await ids('n:1*')).toEqual(['1', '2'])
    expect(await ids('n:?0')).toEqual(['1', '2', '3', '4'])
    expect(await ids('word:pla?e')).toEqual(['2'])
  })

  it('matches wildcards case-sensitively, filterCaseInsensitive=true ignores the case (2.0.0)', async () => {
    expect(await ids('word:PLA*')).toEqual([])
    expect(await ids('word:pla*')).toEqual(['1', '2', '3'])
    expect(await ids('word:new*')).toEqual([])
    const insensitive = async (path: string, method = 'GET', body?: unknown) => admin(method, documentsPath(collection, path), body)
    const list = await insensitive(`?rowsPerPage=100&filterCaseInsensitive=true&filter=${encodeURIComponent('word:PLA*')}`)
    expect(list.body.map((document: Record<string, unknown>) => String(document.id)).sort()).toEqual(['1', '2', '3'])
    expect((await insensitive(`/count?filterCaseInsensitive=true&filter=${encodeURIComponent('word:new*')}`)).body.count).toBe(1)
    expect((await insensitive(`/count?filter=${encodeURIComponent('word:new*')}`)).body.count).toBe(0)
    const search = await insensitive('/search?filterCaseInsensitive=true', 'POST', { filter: 'word:PLAN?', sort: [], projection: [] })
    expect(search.body.map((document: Record<string, unknown>) => document.word).sort()).toEqual(['plane', 'plant'])
    const aggregate = await admin('POST', `/mongodb/collections/${collection}/aggregate?filterCaseInsensitive=true&filter=${encodeURIComponent('word:PLAI*')}`, { pipeline: [] })
    expect(aggregate.body.map((document: Record<string, unknown>) => document.word)).toEqual(['plain'])
    // the generated client has the parameter
    const viaClient = await apis({ accessToken: adminToken }).documentApi.countDocuments({ collectionName: collection, filter: 'word:PLA*', filterCaseInsensitive: true })
    expect(viaClient.count).toBe(3)
  })

  it('takes an empty filter as no filter (2.0.0, the driver answered 400)', async () => {
    expect(await ids('')).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(await ids(' ')).toEqual(['1', '2', '3', '4', '5', '6'])
    const search = await admin('POST', documentsPath(collection, '/search?rowsPerPage=100'), { filter: '', sort: [], projection: [] })
    expect(search.body).toHaveLength(6)
    // update and delete many still need matchAll for a filter that matches everything
    const remove = await admin('DELETE', documentsPath(collection, '/many/delete?filter='), {})
    expect([remove.status, remove.headers.get('x-error-code')]).toEqual([400, '4003'])
    expect(await ids('')).toHaveLength(6)
  })

  it('answers regex, fuzzy and boost queries and invalid filters with 400 and the reason', async () => {
    for (const [filter, kind] of [['word:/pl.*/', 'RegexpQuery'], ['word:plai~', 'FuzzyQuery'], ['word:plain^2', 'BoostQuery']]) {
      const response = await admin('GET', documentsPath(collection, `?filter=${encodeURIComponent(filter!)}`))
      expect(response.status).toBe(400)
      expect(response.headers.get('x-error-message')).toBe('Invalid value for: query parameter filter')
      expect(response.headers.get('x-error-additional-info')).toContain(kind)
    }
    expect((await admin('GET', documentsPath(collection, '?filter=city:('))).status).toBe(400)
  })
})

describe('dates without offset in filters (2.0.0)', () => {
  const collection = `filterDates_${suffix}`
  const dates = (path: string, baseUrl = target().baseUrl, token = adminToken) =>
    request(documentsPath(collection, path), { headers: { authorization: `Bearer ${token}` } }, baseUrl).then(async response => (await response.json() as Array<{ n: number }>).map(document => document.n).sort())

  beforeAll(async () => {
    await admin('PUT', documentsPath(collection, '/many/insert'), [
      { n: 1, at: { $date: '2014-04-19T22:00:00Z' } },
      { n: 2, at: { $date: '2014-04-20T00:00:00Z' } },
    ])
  })

  it('reads them in UTC by default', async () => {
    expect(await dates(`?filter=${encodeURIComponent('at:2014-04-20')}`)).toEqual([2])
    expect(await dates(`?filter=${encodeURIComponent('at:"2014-04-20T00:00:00+02:00"')}`)).toEqual([1])
  })

  it.runIf(isInProcess())('reads them in FILTER_TIME_ZONE', async () => {
    const server = await startExtraServer({ FILTER_TIME_ZONE: 'Europe/Berlin' })
    try {
      const token = await loginToken(target().admin, server.baseUrl)
      expect(await dates(`?filter=${encodeURIComponent('at:2014-04-20')}`, server.baseUrl, token)).toEqual([1])
      expect(await dates(`?filter=${encodeURIComponent('at:[2014-04-20 TO 2014-04-21}')}`, server.baseUrl, token)).toEqual([1, 2])
      expect(await dates(`?filter=${encodeURIComponent('at:2014-04-20T00\\:00\\:00Z')}`, server.baseUrl, token)).toEqual([2])
    }
    finally {
      await server.close()
    }
  })

  it.runIf(isInProcess())('answers 500 for a FILTER_TIME_ZONE that is no time zone', async () => {
    const server = await startExtraServer({ FILTER_TIME_ZONE: 'Mars/Olympus' })
    try {
      const token = await loginToken(target().admin, server.baseUrl)
      const response = await request(documentsPath(collection, `?filter=${encodeURIComponent('at:2014-04-20')}`), { headers: { authorization: `Bearer ${token}` } }, server.baseUrl)
      expect(response.status).toBe(500)
      expect(response.headers.get('x-error-message')).toContain('FILTER_TIME_ZONE')
    }
    finally {
      await server.close()
    }
  })
})
