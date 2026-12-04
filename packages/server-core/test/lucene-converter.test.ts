import { Long, ObjectId } from 'mongodb'
import { afterEach, describe, expect, it } from 'vitest'
import { instantString } from '../src/bson/iso-instant'
import { convertTermValue, filterParameter, luceneToFilter, parseDate, parseLuceneQuery } from '../src/lucene'
import { MongocampError } from '../src/http/errors'

// ported from mongodb-driver `lucene/LuceneQueryConverterSuite.scala` and mongocamp-server `converter/LuceneQueryToolsSuite.scala`

/** The filter as plain JSON with dates as `{"$date": instant}`, like the expected Extended JSON of the Scala suite. */
function comparable(value: unknown): unknown {
  if (value instanceof Date) {
    return { $date: instantString(value) }
  }
  if (value instanceof Long) {
    return value.toNumber()
  }
  if (value instanceof ObjectId) {
    return { $oid: value.toHexString() }
  }
  if (Array.isArray(value)) {
    return value.map(comparable)
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, comparable(entry)]))
  }
  return value
}

function assertQuery(query: string, expectedJson: string, defaultField = 'default') {
  expect(comparable(luceneToFilter(query, defaultField)), query).toEqual(JSON.parse(expectedJson))
}

const originalTimeZone = process.env.TZ

function numberOrText(field: string, regex: string, options = 's') {
  const path = `$${field}`
  return {
    $or: [
      { [field]: { $regex: regex, $options: options } },
      { $expr: { $cond: [{ $isNumber: path }, { $regexMatch: { input: { $toString: path }, regex, options } }, false] } },
    ],
  }
}

function withTimeZone(timeZone: string, body: () => void) {
  process.env.TZ = timeZone
  try {
    body()
  }
  finally {
    process.env.TZ = originalTimeZone
  }
}

afterEach(() => {
  process.env.TZ = originalTimeZone
})

describe('Lucene query converter', () => {
  it('keeps an email address as one term', () => {
    assertQuery('email:john.doe@example.com', '{"email": {"$eq": "john.doe@example.com"}}')
    assertQuery('email:"john.doe@example.com"', '{"email": {"$eq": "john.doe@example.com"}}')
    assertQuery('john.doe@example.com', '{"email": {"$eq": "john.doe@example.com"}}', 'email')
    assertQuery('email:john+tag@example.com', '{"email": {"$eq": "john+tag@example.com"}}')
    assertQuery('email:john\\+tag@example.com', '{"email": {"$eq": "john+tag@example.com"}}')
    assertQuery('-email:john.doe@example.com', '{"email": {"$ne": "john.doe@example.com"}}')
    assertQuery('email:\'john.doe@example.com\'', '{"email": {"$eq": "john.doe@example.com"}}')
    assertQuery('email:o\'brien@example.com', '{"email": {"$eq": "o\'brien@example.com"}}')
  })

  it('escapes regex characters in wildcard queries', () => {
    assertQuery('email:*@example.com', '{"email": {"$regex": "^(.*?)@example\\\\.com$", "$options": "s"}}')
    assertQuery('email:*john+tag@example.com', '{"email": {"$regex": "^(.*?)john\\\\+tag@example\\\\.com$", "$options": "s"}}')
    assertQuery('email:john?doe@*.com', '{"email": {"$regex": "^john.doe@(.*?)\\\\.com$", "$options": "s"}}')
    assertQuery('-email:*@example.com', '{"email": {"$not": {"$regex": "^(.*?)@example\\\\.com$", "$options": "s"}}}')
  })

  it('lets a wildcard query match the whole value', () => {
    assertQuery('name:John*', '{"name": {"$regex": "^John", "$options": "s"}}')
    assertQuery('name:*Dowe', '{"name": {"$regex": "^(.*?)Dowe$", "$options": "s"}}')
    assertQuery('name:*John*', '{"name": {"$regex": "^(.*?)John", "$options": "s"}}')
    assertQuery('name:J?hn', '{"name": {"$regex": "^J.hn$", "$options": "s"}}')
  })

  it('escapes regex characters in prefix queries', () => {
    assertQuery('email:john.doe@*', '{"email": {"$regex": "^john\\\\.doe@", "$options": "s"}}')
    assertQuery('email:john+tag*', '{"email": {"$regex": "^john\\\\+tag", "$options": "s"}}')
    // a pattern of number characters also matches numbers by their text (2.0.0)
    expect(luceneToFilter('version:1.2*', 'x')).toEqual(numberOrText('version', '^1\\.2'))
  })

  it('searches a quoted value as exact value', () => {
    assertQuery('name:"Hallo Welt"', '{"name": {"$eq": "Hallo Welt"}}')
    assertQuery('"Hallo Welt"', '{"name": {"$eq": "Hallo Welt"}}', 'name')
    assertQuery('name:"Hallo  Welt "', '{"name": {"$eq": "Hallo  Welt "}}')
    assertQuery('name:"Hallo \\"Welt\\""', '{"name": {"$eq": "Hallo \\"Welt\\""}}')
    assertQuery('name:"a.b c+d (e)"', '{"name": {"$eq": "a.b c+d (e)"}}')
    assertQuery('name:"\'Hallo Welt\'"', '{"name": {"$eq": "\'Hallo Welt\'"}}')
    assertQuery('name:"Hallo Welt"~2', '{"name": {"$eq": "Hallo Welt"}}')
    assertQuery('-name:"Hallo Welt"', '{"name": {"$ne": "Hallo Welt"}}')
    assertQuery('name:("Hallo Welt" OR "Hello World")', '{"$or": [{"name": {"$eq": "Hallo Welt"}}, {"name": {"$eq": "Hello World"}}]}')
  })

  it('keeps * and ? in a quoted value literal, as in Lucene (2.1.0; 2.0: * was a wildcard)', () => {
    assertQuery('name:"Wie geht\'s?"', '{"name": {"$eq": "Wie geht\'s?"}}')
    assertQuery('name:"Latasha *millan"', '{"name": {"$eq": "Latasha *millan"}}')
    assertQuery('name:"a.b *"', '{"name": {"$eq": "a.b *"}}')
    assertQuery('name:"John Dowe*"', '{"name": {"$eq": "John Dowe*"}}')
    assertQuery('name:"C:\\\\temp*"', '{"name": {"$eq": "C:\\\\temp*"}}')
    assertQuery('-name:"Latasha*millan"', '{"name": {"$ne": "Latasha*millan"}}')
  })

  it('matches a quoted value that converts as value or as text (2.1.0)', () => {
    assertQuery('note:"2024-06-15T12:00:00Z"', '{"$or": [{"note": {"$eq": {"$date": "2024-06-15T12:00:00Z"}}}, {"note": {"$eq": "2024-06-15T12:00:00Z"}}]}')
    assertQuery('zip:"12345"', '{"$or": [{"zip": {"$eq": 12345}}, {"zip": {"$eq": "12345"}}]}')
    assertQuery('-note:"2024-06-15T12:00:00Z"', '{"$and": [{"note": {"$ne": {"$date": "2024-06-15T12:00:00Z"}}}, {"note": {"$ne": "2024-06-15T12:00:00Z"}}]}')
    // unquoted it stays the value only
    assertQuery('zip:12345', '{"zip": {"$eq": 12345}}')
  })

  it('lets an inclusive bare date as upper bound cover its whole day (2.1.0)', () => {
    assertQuery('at:[* TO 2024-06-15]', '{"at": {"$lt": {"$date": "2024-06-16T00:00:00Z"}}}')
    assertQuery('at:[2024-06-14 TO 2024-06-15]', '{"at": {"$lt": {"$date": "2024-06-16T00:00:00Z"}, "$gte": {"$date": "2024-06-14T00:00:00Z"}}}')
    assertQuery('at:<=2024-12-31', '{"at": {"$lt": {"$date": "2025-01-01T00:00:00Z"}}}')
    // exclusive, or with a time, the bound stays as written
    assertQuery('at:{* TO 2024-06-15}', '{"at": {"$lt": {"$date": "2024-06-15T00:00:00Z"}}}')
    assertQuery('at:[* TO 2024-06-15T12:00]', '{"at": {"$lte": {"$date": "2024-06-15T12:00:00Z"}}}')
    expect(comparable(luceneToFilter('at:[* TO 2024-03-30]', 'x', { timeZone: 'Europe/Berlin' }))).toEqual({ at: { $lt: { $date: '2024-03-30T23:00:00Z' } } })
  })

  it('matches ObjectId ids by their hex text with a prefix or a wildcard on _id (2.1.0)', () => {
    const objectId = (regex: string) => ({ $expr: { $and: [{ $eq: [{ $type: '$_id' }, 'objectId'] }, { $regexMatch: { input: { $toString: '$_id' }, regex, options: 'i' } }] } })
    // 3.0.0: a hex prefix is the range of ObjectIds that start with it (the _id index serves it)
    const range = { $gte: { $oid: '6ad700000000000000000000' }, $lte: { $oid: '6ad7ffffffffffffffffffff' } }
    expect(comparable(luceneToFilter('_id:6ad7*', 'x'))).toEqual({ $or: [{ _id: { $regex: '^6ad7', $options: 's' } }, { _id: range }] })
    expect(comparable(luceneToFilter('_id:6AD7*', 'x'))).toEqual({ $or: [{ _id: { $regex: '^6AD7', $options: 's' } }, { _id: range }] })
    expect(comparable(luceneToFilter('-_id:6ad7*', 'x'))).toEqual({ $and: [{ _id: { $not: { $regex: '^6ad7', $options: 's' } } }, { _id: { $not: range } }] })
    // a wildcard inside the text cannot be a range: the hex text of the ObjectIds (no index)
    expect(comparable(luceneToFilter('_id:*fa38*', 'x'))).toEqual({ $or: [{ _id: { $regex: '^(.*?)fa38', $options: 's' } }, objectId('^(.*?)fa38')] })
    // other characters cannot be in a hex text, other fields stay as they are
    assertQuery('_id:abc-*', '{"_id": {"$regex": "^abc\\\\-", "$options": "s"}}')
    assertQuery('other:6ad7*', '{"other": {"$regex": "^6ad7", "$options": "s"}}')
  })

  it('matches quoted date-like text as text too (3.0.0: kept from 2.1.0, documented)', () => {
    const filter = comparable(luceneToFilter('title:"2024-01-01"', 'x')) as { $or: Array<Record<string, unknown>> }
    expect(filter.$or).toContainEqual({ title: { $eq: '2024-01-01' } })
    expect(filter.$or).toContainEqual({ title: { $eq: { $date: '2024-01-01T00:00:00Z' } } })
  })

  it('keeps the offset of a date', () => {
    const expected = '{"registered": {"$eq": {"$date": "2014-04-19T20:44:27Z"}}}'
    assertQuery('registered:20140419T224427000\\+0200', expected)
    assertQuery('registered:20140419T224427\\+0200', expected)
    assertQuery('registered:2014-04-19T22\\:44\\:27.000+02\\:00', expected)
    // quoted: the date or the same text (2.1.0)
    assertQuery('registered:"2014-04-19T22:44:27+02:00"', '{"$or": [{"registered": {"$eq": {"$date": "2014-04-19T20:44:27Z"}}}, {"registered": {"$eq": "2014-04-19T22:44:27+02:00"}}]}')
  })

  it('reads a date with Z as UTC', () => {
    withTimeZone('Europe/Berlin', () => {
      const expected = '{"registered": {"$eq": {"$date": "2014-04-19T22:44:27Z"}}}'
      assertQuery('registered:20140419T224427000Z', expected)
      assertQuery('registered:20140419T224427Z', expected)
      assertQuery('registered:2014-04-19T22\\:44\\:27Z', expected)
      assertQuery('registered:20140419T2244Z', '{"registered": {"$eq": {"$date": "2014-04-19T22:44:00Z"}}}')
    })
  })

  it('reads a date without offset in UTC, whatever the time zone of the process (2.0.0)', () => {
    for (const processZone of ['UTC', 'Europe/Berlin', 'America/New_York']) {
      withTimeZone(processZone, () => {
        const expected = '{"registered": {"$eq": {"$date": "2014-04-19T22:44:27Z"}}}'
        assertQuery('registered:20140419T224427000', expected)
        assertQuery('registered:20140419T224427', expected)
        assertQuery('registered:2014-04-19T22\\:44\\:27', expected)
        assertQuery('registered:20140419T2244', '{"registered": {"$eq": {"$date": "2014-04-19T22:44:00Z"}}}')
        assertQuery('registered:2014-04-19', '{"registered": {"$eq": {"$date": "2014-04-19T00:00:00Z"}}}')
      })
    }
  })

  it('reads a date without offset in the time zone of the option (FILTER_TIME_ZONE)', () => {
    const berlin = (query: string) => comparable(luceneToFilter(query, 'x', { timeZone: 'Europe/Berlin' }))
    const expected = { registered: { $eq: { $date: '2014-04-19T20:44:27Z' } } }
    expect(berlin('registered:20140419T224427000')).toEqual(expected)
    expect(berlin('registered:20140419T224427')).toEqual(expected)
    expect(berlin('registered:2014-04-19T22\\:44\\:27')).toEqual(expected)
    expect(berlin('registered:2014-04-19')).toEqual({ registered: { $eq: { $date: '2014-04-18T22:00:00Z' } } })
    // winter time
    expect(berlin('registered:2014-01-19')).toEqual({ registered: { $eq: { $date: '2014-01-18T23:00:00Z' } } })
    // an offset is stronger than the time zone
    expect(berlin('registered:20140419T224427000\\+0200')).toEqual(expected)
    expect(berlin('registered:2014-04-19T22\\:44\\:27Z')).toEqual({ registered: { $eq: { $date: '2014-04-19T22:44:27Z' } } })
    // ranges use the time zone too
    expect(berlin('registered:[2014-04-19 TO 2014-04-20}')).toEqual({ registered: { $lt: { $date: '2014-04-19T22:00:00Z' }, $gte: { $date: '2014-04-18T22:00:00Z' } } })
    // a fixed offset as zone name
    expect(comparable(luceneToFilter('registered:2014-04-19', 'x', { timeZone: '+05:30' }))).toEqual({ registered: { $eq: { $date: '2014-04-18T18:30:00Z' } } })
  })

  it('handles the daylight saving changes of the time zone', () => {
    const at = (text: string, timeZone: string) => parseDate(text, timeZone)?.toISOString()
    // the gap (02:00 → 03:00 on 2014-03-30 in Berlin): no date, the value stays text
    expect(at('2014-03-30T02:30', 'Europe/Berlin')).toBeUndefined()
    expect(convertTermValue('2014-03-30T02:30', 'Europe/Berlin')).toBe('2014-03-30T02:30')
    expect(at('2014-03-30T03:30', 'Europe/Berlin')).toBe('2014-03-30T01:30:00.000Z')
    // the overlap (03:00 → 02:00 on 2014-10-26): the earlier instant, still summer time
    expect(at('2014-10-26T02:30', 'Europe/Berlin')).toBe('2014-10-26T00:30:00.000Z')
    expect(at('2014-10-26T03:30', 'Europe/Berlin')).toBe('2014-10-26T02:30:00.000Z')
    // New York: gap and overlap at 02:00 local time
    expect(at('2014-03-09T02:30', 'America/New_York')).toBeUndefined()
    expect(at('2014-11-02T01:30', 'America/New_York')).toBe('2014-11-02T05:30:00.000Z')
    // years below 100 and the UTC fast path
    expect(at('0007-01-01', 'UTC')).toBe('0007-01-01T00:00:00.000Z')
    expect(at('0007-01-01', 'Europe/Berlin')).toBe('0006-12-31T23:06:32.000Z')
  })

  it('respects the offset in a date range', () => {
    assertQuery(
      'registered:[2014-04-20T00\\:00\\:00+02\\:00 TO 2014-04-22T23\\:59\\:59+02\\:00]',
      '{"registered": {"$lte": {"$date": "2014-04-22T21:59:59Z"}, "$gte": {"$date": "2014-04-19T22:00:00Z"}}}',
    )
  })

  it('parses dates strictly', () => {
    assertQuery('code:20140419T224427000X', '{"code": {"$eq": "20140419T224427000X"}}')
    assertQuery('code:20140419T22442', '{"code": {"$eq": "20140419T22442"}}')
    assertQuery('code:20141319T224427', '{"code": {"$eq": "20141319T224427"}}')
  })

  it('converts open ranges', () => {
    assertQuery('n:[5 TO *]', '{"n": {"$gte": 5}}')
    assertQuery('n:[* TO 5]', '{"n": {"$lte": 5}}')
    assertQuery('n:{5 TO *]', '{"n": {"$gt": 5}}')
    assertQuery('n:[* TO 5}', '{"n": {"$lt": 5}}')
    assertQuery('n:[5 TO 50]', '{"n": {"$gte": 5, "$lte": 50}}')
    assertQuery('n:{5 TO 50}', '{"n": {"$gt": 5, "$lt": 50}}')
    assertQuery('-n:[5 TO *]', '{"n": {"$not": {"$gte": 5}}}')
    assertQuery('d:[2018-01-01T00:00:00Z TO *]', '{"d": {"$gte": {"$date": "2018-01-01T00:00:00Z"}}}')
    assertQuery('d:[* TO 2018-01-01T00:00:00Z]', '{"d": {"$lte": {"$date": "2018-01-01T00:00:00Z"}}}')
    assertQuery('n:[* TO *]', '{"n": {"$exists": true}}')
  })

  it('converts comparison operators', () => {
    assertQuery('n:>=5', '{"n": {"$gte": 5}}')
    assertQuery('n:>5', '{"n": {"$gt": 5}}')
    assertQuery('n:<=5', '{"n": {"$lte": 5}}')
    assertQuery('n:<5', '{"n": {"$lt": 5}}')
    assertQuery('n:>=2.5', '{"n": {"$gte": 2.5}}')
    assertQuery('-n:>=5', '{"n": {"$not": {"$gte": 5}}}')
    assertQuery('n:>=5 AND n:<10', '{"$and": [{"n": {"$gte": 5}}, {"n": {"$lt": 10}}]}')
    assertQuery('d:>=2018-01-01T00\\:00\\:00Z', '{"d": {"$gte": {"$date": "2018-01-01T00:00:00Z"}}}')
    // quoted values are exact values
    assertQuery('n:">=5"', '{"n": {"$eq": ">=5"}}')
  })

  it('converts exists', () => {
    assertQuery('_exists_:opt', '{"opt": {"$exists": true}}')
    assertQuery('-_exists_:opt', '{"opt": {"$exists": false}}')
    assertQuery('NOT _exists_:opt', '{"opt": {"$exists": false}}')
    assertQuery('_exists_:opt AND a:b', '{"$and": [{"opt": {"$exists": true}}, {"a": {"$eq": "b"}}]}')
    assertQuery('n:*', '{"n": {"$exists": true}}')
    assertQuery('_id:*', '{"_id": {"$exists": true}}')
    assertQuery('name:*', '{"name": {"$exists": true}}')
    assertQuery('-n:*', '{"n": {"$exists": false}}')
  })

  it('matches all documents', () => {
    assertQuery('*:*', '{}')
  })

  it('refuses unsupported queries', () => {
    expect(() => luceneToFilter('name:foo~', 'default')).toThrow('Unsupported lucene query <FuzzyQuery>')
    expect(() => luceneToFilter('name:foo^2', 'default')).toThrow('Unsupported lucene query <BoostQuery>')
    expect(() => luceneToFilter('name:/fo.*/', 'default')).toThrow('Unsupported lucene query <RegexpQuery>')
  })

  // from the search suites: the filters of the boolean combinations
  it('negates a group as a whole (2.0.0: the driver negated every term of an AND group)', () => {
    // not any of the alternatives: $nor of them
    assertQuery('NOT fieldName:(\'value1\' OR \'value2\' OR \'value2\')', '{"$nor": [{"fieldName": {"$eq": "value1"}}, {"fieldName": {"$eq": "value2"}}, {"fieldName": {"$eq": "value2"}}]}', 'ube')
    // not all of them: $nor of the group
    assertQuery('NOT fieldName:(\'value1\' AND \'value2\' AND \'value2\')', '{"$nor": [{"$and": [{"fieldName": {"$eq": "value1"}}, {"fieldName": {"$eq": "value2"}}, {"fieldName": {"$eq": "value2"}}]}]}', 'ube')
    assertQuery('-(a:1 AND b:2) c:3', '{"$and": [{"c": {"$eq": 3}}, {"$nor": [{"$and": [{"a": {"$eq": 1}}, {"b": {"$eq": 2}}]}]}]}')
    assertQuery('-(a:1 -b:2)', '{"$nor": [{"$and": [{"a": {"$eq": 1}}, {"b": {"$ne": 2}}]}]}')
  })

  it('converts values to numbers, booleans and dates only in the form the JVM writes them', () => {
    assertQuery('a:123 b:1.5 c:true d:0x5 f:TRUE g:1.0', '{"$or": [{"a": {"$eq": 123}}, {"b": {"$eq": 1.5}}, {"c": {"$eq": true}}, {"d": {"$eq": "0x5"}}, {"f": {"$eq": "TRUE"}}, {"g": {"$eq": 1}}]}')
    expect(luceneToFilter('n:9007199254740993', 'x')).toEqual({ n: { $eq: Long.fromString('9007199254740993') } })
  })

  // 2.0.0: only full dates are dates; the partial forms of Joda's ISO parser (years, year-month, week and ordinal dates) stay text
  const values: Array<[string, unknown]> = [
    ['5', 5],
    ['-5', -5],
    ['2.5', 2.5],
    ['5.0', 5],
    ['true', true],
    ['007', '007'],
    ['05', '05'],
    ['2014', 2014],
    ['2014-04', '2014-04'],
    ['2014-W16-7', '2014-W16-7'],
    ['2014-110', '2014-110'],
    ['T10:00', 'T10:00'],
    ['2014-4-20', '2014-4-20'],
    ['12345-04-20', '12345-04-20'],
    ['2014-04-20', new Date('2014-04-20T00:00:00Z')],
    ['2014-04-20T10:00', new Date('2014-04-20T10:00:00Z')],
    ['2014-04-20T10:00:00.5+02:00', new Date('2014-04-20T08:00:00.500Z')],
    ['2014-04-31', '2014-04-31'],
    ['20140420T100000Z', new Date('2014-04-20T10:00:00Z')],
    ['20140420', 20140420],
  ]
  it.each(values)('reads the term value %s', (text, expected) => {
    withTimeZone('UTC', () => expect(convertTermValue(text)).toEqual(expected))
  })

  it('makes wildcards case-sensitive by default and ignores the case on request (2.0.0)', () => {
    // a prefix is ^ and the literal text, which MongoDB answers with index bounds
    expect(luceneToFilter('name:Joh*', 'x')).toEqual({ name: { $regex: '^Joh', $options: 's' } })
    expect(luceneToFilter('name:Joh*', 'x', { caseInsensitive: true })).toEqual({ name: { $regex: '^Joh', $options: 'is' } })
    // a pattern that does not end with * keeps the end anchor
    expect(luceneToFilter('name:J*n', 'x')).toEqual({ name: { $regex: '^J(.*?)n$', $options: 's' } })
    expect(luceneToFilter('name:J?hn', 'x', { caseInsensitive: true })).toEqual({ name: { $regex: '^J.hn$', $options: 'is' } })
    // a leading wildcard cannot use index bounds, the text is still matched as a whole
    expect(luceneToFilter('name:*ohn', 'x')).toEqual({ name: { $regex: '^(.*?)ohn$', $options: 's' } })
    expect(luceneToFilter('name:*oh*', 'x')).toEqual({ name: { $regex: '^(.*?)oh', $options: 's' } })
    // escaped metacharacters stay literal, also at the end of a prefix
    expect(luceneToFilter(String.raw`name:a\.b\(*`, 'x')).toEqual({ name: { $regex: String.raw`^a\.b\(`, $options: 's' } })
    // a literal * is no character of a number: no number branch
    expect(luceneToFilter(String.raw`name:100\**`, 'x')).toEqual({ name: { $regex: String.raw`^100\*`, $options: 's' } })
    expect(luceneToFilter(String.raw`name:a\\*`, 'x')).toEqual({ name: { $regex: '^a\\\\', $options: 's' } })
    // the number branch takes the same options
    expect(luceneToFilter('n:1*', 'x', { caseInsensitive: true })).toEqual(numberOrText('n', '^1', 'is'))
    expect(luceneToFilter('-name:Joh*', 'x', { caseInsensitive: true })).toEqual({ name: { $not: { $regex: '^Joh', $options: 'is' } } })
  })

  it('matches numbers by their text for patterns of number characters', () => {
    expect(luceneToFilter('n:1*', 'x')).toEqual(numberOrText('n', '^1'))
    expect(luceneToFilter('n:2?5', 'x')).toEqual(numberOrText('n', '^2.5$'))
    expect(luceneToFilter('n:*.5', 'x')).toEqual(numberOrText('n', '^(.*?)\\.5$'))
    expect(luceneToFilter('-n:1*', 'x')).toEqual({ $nor: numberOrText('n', '^1').$or })
    // other characters: text only
    expect(luceneToFilter('n:1a*', 'x')).toEqual({ n: { $regex: '^1a', $options: 's' } })
    expect(luceneToFilter(String.raw`n:\-*`, 'x')).toEqual({ n: { $regex: '^\\-', $options: 's' } })
  })

  it('searches a converted value also as text with searchWithValueAndString', () => {
    expect(comparable(luceneToFilter('stringNumber: 123', 'id', { searchWithValueAndString: true })))
      .toEqual({ $or: [{ stringNumber: { $eq: 123 } }, { stringNumber: { $eq: '123' } }] })
  })

  it('combines clauses like the classic query parser', () => {
    assertQuery('a:1 b:2', '{"$or": [{"a": {"$eq": 1}}, {"b": {"$eq": 2}}]}')
    // `+a +b c`: c is optional next to required clauses (2.0.0: the driver required c too)
    assertQuery('a:1 AND b:2 OR c:3', '{"$and": [{"a": {"$eq": 1}}, {"b": {"$eq": 2}}]}')
    // `a +b +c`
    assertQuery('a:1 OR b:2 AND c:3', '{"$and": [{"b": {"$eq": 2}}, {"c": {"$eq": 3}}]}')
    // optional clauses with a prohibited one: one of the optional ones and not the prohibited one
    assertQuery('a:1 b:2 -c:3', '{"$and": [{"$or": [{"a": {"$eq": 1}}, {"b": {"$eq": 2}}]}, {"c": {"$ne": 3}}]}')
    // a group of prohibited clauses only: every document except them
    assertQuery('-a:1 -b:2', '{"$and": [{"a": {"$ne": 1}}, {"b": {"$ne": 2}}]}')
    // nested groups keep their own rules
    assertQuery('(a:1 OR b:2) AND (c:3 OR d:4)', '{"$and": [{"$or": [{"a": {"$eq": 1}}, {"b": {"$eq": 2}}]}, {"$or": [{"c": {"$eq": 3}}, {"d": {"$eq": 4}}]}]}')
    assertQuery('+a:1 (b:2 c:3)', '{"a": {"$eq": 1}}')
    // match all as an alternative matches every document, prohibited it matches none
    assertQuery('*:* OR a:1', '{}')
    assertQuery('-*:*', '{"_id": {"$exists": false}}')
    assertQuery('+a:1 -b:2', '{"$and": [{"a": {"$eq": 1}}, {"b": {"$ne": 2}}]}')
    assertQuery('name: Hallo Welt', '{"$or": [{"name": {"$eq": "Hallo"}}, {"nickname": {"$eq": "Welt"}}]}', 'nickname')
    assertQuery('(a:1)', '{"a": {"$eq": 1}}')
    assertQuery('a:\'\'', '{}')
  })
})

describe('ids on declared refs (2.6.0)', () => {
  const hex = '507f1f77bcf86cd799439011'
  const refs = { idFields: ['customerId', 'tagIds'] }
  const filter = (query: string) => luceneToFilter(query, '', refs)

  it('matches the ObjectId and the text of a ref, quoted or not', () => {
    for (const query of [`customerId:${hex}`, `customerId:"${hex}"`, `customerId:${hex.toUpperCase()}`]) {
      const { customerId } = filter(query) as { customerId: { $in: unknown[] } }
      expect(customerId.$in[0]).toBeInstanceOf(ObjectId)
      expect((customerId.$in[0] as ObjectId).toHexString()).toBe(hex)
      expect(customerId.$in[1]).toBe(query.includes('"') ? hex : query.split(':')[1])
    }
  })

  it('negates with $nin and combines with OR', () => {
    expect(filter(`-customerId:${hex}`)).toEqual({ customerId: { $nin: [new ObjectId(hex), hex] } })
    const other = '507f1f77bcf86cd799439012'
    expect(filter(`customerId:${hex} OR tagIds:${other}`)).toEqual({ $or: [
      { customerId: { $in: [new ObjectId(hex), hex] } },
      { tagIds: { $in: [new ObjectId(other), other] } },
    ] })
  })

  it('leaves other fields, other values, prefixes and ranges as they were', () => {
    expect(filter(`otherId:${hex}`)).toEqual({ otherId: { $eq: hex } })
    expect(filter('customerId:123')).toEqual({ customerId: { $eq: 123 } })
    expect(filter('customerId:507f1f77bcf86cd79943901z')).toEqual({ customerId: { $eq: '507f1f77bcf86cd79943901z' } })
    expect(filter(`customerId:${hex.slice(0, 6)}*`)).toEqual({ customerId: { $regex: `^${hex.slice(0, 6)}`, $options: 's' } })
    expect(filter(`customerId:[${hex} TO *]`)).toEqual({ customerId: { $gte: hex } })
    expect(luceneToFilter(`customerId:${hex}`, '')).toEqual({ customerId: { $eq: hex } })
  })

  it('is passed by the filter parameter', () => {
    expect(filterParameter(`customerId:${hex}`, refs)).toEqual({ customerId: { $in: [new ObjectId(hex), hex] } })
  })
})

describe('the filter parameter of the server (LuceneQueryTools)', () => {
  it('is empty without a query', () => {
    expect(filterParameter(undefined)).toEqual({})
    expect(filterParameter(null)).toEqual({})
  })

  it('becomes a map for the database, terms without a field use the field ""', () => {
    expect(filterParameter('name:John')).toEqual({ name: { $eq: 'John' } })
    expect(Object.keys(filterParameter('age:[18 TO 65]'))).toEqual(['age'])
    expect(filterParameter('John')).toEqual({ '': { $eq: 'John' } })
  })

  it('keeps a quoted value with special characters one value', () => {
    expect(filterParameter('city:"x:y"')).toEqual({ city: { $eq: 'x:y' } })
  })

  it('answers a filter that cannot be parsed or converted as decode failure with the reason', () => {
    // an empty filter is no filter since 2.0.0 (the driver could not parse it)
    expect(filterParameter('')).toEqual({})
    expect(filterParameter(' \t')).toEqual({})
    for (const filter of ['name:(unclosed', 'city:(']) {
      try {
        filterParameter(filter)
        expect.unreachable(filter)
      }
      catch (error) {
        expect(error).toBeInstanceOf(MongocampError)
        expect((error as MongocampError).status).toBe(400)
        expect((error as MongocampError).code).toBe(4001)
        expect((error as MongocampError).message).toBe('Invalid value for: query parameter filter')
        expect((error as MongocampError).additionalInfo).toMatch(/^Cannot parse/)
      }
    }
    for (const [filter, kind] of [['word:/pl.*/', 'RegexpQuery'], ['word:plai~', 'FuzzyQuery'], ['word:plain^2', 'BoostQuery']]) {
      try {
        filterParameter(filter)
        expect.unreachable(filter)
      }
      catch (error) {
        expect((error as MongocampError).additionalInfo).toContain(kind)
      }
    }
  })

  it('parses escapes in field names and terms', () => {
    expect(parseLuceneQuery('my\\ field:a\\:b', '')).toEqual({ type: 'term', field: 'my field', text: 'a:b' })
  })
})
