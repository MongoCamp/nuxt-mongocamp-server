import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Collection, Db, Document } from 'mongodb'
import { BSON, Decimal128, Double, Int32, Long, MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { convertFields } from '../src/bson/request'
import { filterParameter, luceneToFilter, parseLuceneQuery } from '../src/lucene'
import type { LuceneQuery } from '../src/lucene'

// the searches of mongodb-driver `LuceneSearchSuite`, `LuceneSearchCasesSuite`, `LuceneEscapeSearchSuite` and `LuceneConformanceSuite`
// against the local MongoDB

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
let client: MongoClient
let db: Db

const originalTimeZone = process.env.TZ

async function filled(name: string, documents: Document[]): Promise<Collection> {
  const collection = db.collection(name)
  await collection.insertMany(documents)
  return collection
}

beforeAll(async () => {
  client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 3000 })
  await client.connect()
  db = client.db(`mongocamp_unit_${randomBytes(4).toString('hex')}`)
})

afterAll(async () => {
  process.env.TZ = originalTimeZone
  await db?.dropDatabase()
  await client?.close()
})

describe('searches on the people of the driver (LuceneSearchSuite)', () => {
  let people: Collection
  const find = (query: string, defaultField: string, options = {}) =>
    people.find(luceneToFilter(query, defaultField, options)).sort({ balance: -1 }).toArray()

  beforeAll(async () => {
    const lines = readFileSync(new URL('./fixtures/people.ndjson', import.meta.url), 'utf8').split('\n').filter(line => line.trim() !== '')
    // the dates of the file have an offset without colon (+0000)
    const documents = lines.map(line => BSON.EJSON.parse(line.replace(/("\$date"\s*:\s*"[^"]+)([+-]\d{2})(\d{2})"/g, '$1$2:$3"'), { relaxed: false }) as Document)
    people = await filled('people', documents)
  })

  it('searches a number in a string only with searchWithValueAndString', async () => {
    expect(await find('stringNumber: 123', 'id')).toHaveLength(0)
    const search = await find('stringNumber: 123', 'id', { searchWithValueAndString: true })
    expect(search.map(person => [person.name, person.age])).toEqual([['Cheryl Hoffman', 25]])
  })

  it('searches with an extended query', async () => {
    // `(fruit AND age) +name:*Cecile* -active:false +id:123`: the group is optional next to the required clauses (2.0.0: the driver
    // read it as `(group OR name) AND ...` and found Terra Salinas, who matches the group only)
    expect(await find('(favoriteFruit:"apple" AND age:"25") OR name:*Cecile* AND -active:false AND 123', 'id')).toEqual([])
    const terra = await find('(favoriteFruit:"apple" AND age:"25") OR (name:*Cecile* AND -active:false AND 123)', 'id')
    expect(terra.map(person => [person.name, person.age])).toContainEqual(['Terra Salinas', 25])
    expect(terra.every(person => (person.favoriteFruit === 'apple' && person.age === 25) || String(person.name).includes('Cecile'))).toBe(true)
  })

  it('filters numbers between two values', async () => {
    const search = await find('[1010 TO 1052.3]', 'balance')
    expect(search).toHaveLength(3)
    expect([search[0]!.name, search[0]!.age]).toEqual(['Mason Donaldson', 28])
    expect(search[2]!.name).toBe('Nash Dunn')
    const negated = await find('-[1010 TO 1052.3]', 'balance')
    expect(negated).toHaveLength(197)
    expect([negated[0]!.name, negated[0]!.age, negated[0]!.balance]).toEqual(['Diaz Jacobs', 29, 3996])
  })

  it('filters dates between two values', async () => {
    const search = await find('[2014-04-20T00:00:00Z TO 2014-04-22T23:59:59Z]', 'registered')
    expect(search).toHaveLength(7)
    expect([search[0]!.name, search[0]!.age, search[0]!.balance]).toEqual(['Allison Turner', 25, 3961])
  })

  it('finds a date in every form', async () => {
    for (const query of ['registered:20140420T004427000\\+0200', 'registered:20140419T224427000Z', 'registered:2014-04-19T22\\:44\\:27Z', 'registered:"2014-04-20T00:44:27+02:00"']) {
      expect((await find(query, 'unbekannt')).map(person => person.name), query).toEqual(['Latasha Mcmillan'])
    }
    // without offset: UTC by default (2.0.0), the time zone of the process does not count; FILTER_TIME_ZONE picks another one
    process.env.TZ = 'Europe/Berlin'
    try {
      expect((await find('registered:20140419T224427000', 'unbekannt')).map(person => person.name)).toEqual(['Latasha Mcmillan'])
      expect(await find('registered:20140420T004427000', 'unbekannt')).toEqual([])
      expect((await find('registered:20140420T004427000', 'unbekannt', { timeZone: 'Europe/Berlin' })).map(person => person.name)).toEqual(['Latasha Mcmillan'])
    }
    finally {
      process.env.TZ = originalTimeZone
    }
  })

  it('searches a quoted value as exact value', async () => {
    expect((await find('name:"Latasha Mcmillan"', 'unbekannt')).map(person => person.name)).toEqual(['Latasha Mcmillan'])
    for (const query of ['name:"Latasha"', 'name:"Mcmillan Latasha"', 'name:"latasha mcmillan"', 'name:"Latasha  Mcmillan"']) {
      expect(await find(query, 'unbekannt'), query).toHaveLength(0)
    }
    expect(await find('-name:"Latasha Mcmillan"', 'unbekannt')).toHaveLength(199)
  })

  it('lets a wildcard match the whole value, case-insensitive with caseInsensitive', async () => {
    const cases: Record<string, string[]> = {
      // 2.1.0: a wildcard with a space is written with an escaped space, a quoted * is literal
      'name:*sha\\ Mcmil*': ['Latasha Mcmillan'],
      'name:*SHA\\ MCMIL*': ['Latasha Mcmillan'],
      'name:Latasha\\ Mc*': ['Latasha Mcmillan'],
      'name:*sha\\ Mcmillan': ['Latasha Mcmillan'],
      'name:sha\\ Mcmil*': [],
      'name:*sha\\ Mcmil': [],
      'name:"*sha Mcmil*"': [],
      'name:Latash*': ['Latasha Mcmillan'],
      'name:atasha*': [],
      'Latasha*': ['Latasha Mcmillan'],
      '*Mcmillan': ['Latasha Mcmillan'],
      '*Mcmil*': ['Latasha Mcmillan'],
      'Latasha\\ *millan': ['Latasha Mcmillan'],
      '"Latasha *millan"': [],
    }
    for (const [query, expected] of Object.entries(cases)) {
      expect((await find(query, 'name', { caseInsensitive: true })).map(person => person.name), query).toEqual(expected)
    }
    // a quoted * is literal since 2.1.0: the unquoted pattern excludes Latasha Mcmillan
    for (const query of ['-name:*Mcmillan', '-name:*Mcmil*', '-name:Latasha*millan']) {
      expect(await find(query, 'ube'), query).toHaveLength(199)
    }
  })

  it('finds email addresses as one value', async () => {
    for (const query of ['email:latashamcmillan@ultrimax.com', 'email:"latashamcmillan@ultrimax.com"', 'latashamcmillan@ultrimax.com']) {
      expect((await find(query, 'email')).map(person => person.name), query).toEqual(['Latasha Mcmillan'])
    }
    expect(await find('-email:latashamcmillan@ultrimax.com', 'ube')).toHaveLength(199)
    for (const query of ['email:*@ultrimax.com', 'email:latashamcmillan@*', 'email:*mcmillan@ultri*', 'email:latashamcmillan@ultrimax?com']) {
      expect((await find(query, 'ube')).map(person => person.name), query).toEqual(['Latasha Mcmillan'])
    }
    expect(await find('email:*@ultrimax.co.', 'ube')).toHaveLength(0)
  })

  it('searches for values with or', async () => {
    expect(await find('-name:"Latasha Mcmillan" AND -name:"Diaz Jacobs"', 'ube')).toHaveLength(198)
    expect(await find('-name:("Latasha Mcmillan" OR "Diaz Jacobs")', 'ube')).toHaveLength(198)
    expect(await find('name:("Latasha Mcmillan" OR "Diaz Jacobs")', 'ube')).toHaveLength(2)
  })
})

const date = (value: string) => new Date(value)

describe('search cases (LuceneSearchCasesSuite)', () => {
  const documents = [
    { name: 'John W. Dowe', email: 'john.w.dowe@example.com', registered: date('2014-04-19T22:44:27Z') },
    { name: 'JohnDowe', email: 'john+dowe@example.com' },
    { name: 'John Dowe', email: 'john.dowe@example.com', registered: date('2014-04-20T10:00:00Z') },
    { name: 'Big John W. Dowe' },
    { name: 'John W. Dowe Jr.' },
    { name: 'Jane Dowe', registered: date('2014-04-22T23:59:59Z') },
    { name: 'john dowe' },
    { name: 'Hallo Welt' },
    { name: 'Hallo  Welt' },
    { name: 'Hallo "Welt"' },
    { name: 'Wie geht\'s?' },
    { name: 'Hallo' },
    { name: 'Nick Welt', nickname: 'Welt' },
    { name: 'O\'Brien', email: 'o\'brien@example.com' },
    { name: 'Example X', email: 'x@exampleXcom' },
    { name: 'Line Breaks', text: 'first line\nsecond line' },
  ]
  const allNames = documents.map(document => document.name)
  const allExcept = (names: string[]) => allNames.filter(name => !names.includes(name))
  const startsWithJohn = ['John W. Dowe', 'JohnDowe', 'John Dowe', 'John W. Dowe Jr.', 'john dowe']
  const cases: Array<[string, string[], string]> = [
    ['email:john.w.dowe@example.com', ['John W. Dowe'], 'email address is searched as one value'],
    ['email:"john.w.dowe@example.com"', ['John W. Dowe'], 'quoted email address'],
    ['email:\'john.w.dowe@example.com\'', ['John W. Dowe'], 'single quotes are removed'],
    ['email:john+dowe@example.com', ['JohnDowe'], 'email address with plus'],
    ['email:o\'brien@example.com', ['O\'Brien'], 'single quote inside the value is kept'],
    ['email:*@example.com', ['John W. Dowe', 'JohnDowe', 'John Dowe', 'O\'Brien'], 'regex characters like . are escaped'],
    ['-email:john.w.dowe@example.com', allExcept(['John W. Dowe']), 'negated email address'],
    ['name:"John Dowe"', ['John Dowe'], 'quoted value is searched as exact value'],
    ['name:"john dowe"', ['john dowe'], 'exact value is case-sensitive'],
    ['name:"John"', [], 'exact value is no contains search'],
    ['name:"Hallo Welt"', ['Hallo Welt'], 'exact value with whitespace'],
    ['name:"Hallo  Welt"', ['Hallo  Welt'], 'whitespace of the exact value is kept'],
    ['name:"Hallo \\"Welt\\""', ['Hallo "Welt"'], 'quotes are escaped with a backslash'],
    ['name:"Wie geht\'s?"', ['Wie geht\'s?'], '? is no wildcard in a quoted value'],
    ['-name:"John Dowe"', allExcept(['John Dowe']), 'negated exact value'],
    ['name: Hallo Welt', ['Hallo', 'Nick Welt'], 'name is Hallo OR the default field is Welt'],
    ['name:John* Dowe', startsWithJohn, 'name starts with John OR the default field is Dowe'],
    ['name:John*', startsWithJohn, 'starts with'],
    ['name:*Dowe', ['John W. Dowe', 'JohnDowe', 'John Dowe', 'Big John W. Dowe', 'Jane Dowe', 'john dowe'], 'ends with'],
    ['name:*W.\\ Dowe*', ['John W. Dowe', 'Big John W. Dowe', 'John W. Dowe Jr.'], 'contains'],
    ['name:John*Dowe', ['John W. Dowe', 'JohnDowe', 'John Dowe', 'john dowe'], '* matches any text, also no text'],
    ['name:John\\ *\\ Dowe', ['John W. Dowe'], '* between whitespace needs text between the words'],
    ['name:*John*Dowe*', ['John W. Dowe', 'JohnDowe', 'John Dowe', 'Big John W. Dowe', 'John W. Dowe Jr.', 'john dowe'], 'contains John and later Dowe'],
    ['name:"John*Dowe"', [], 'a quoted * is literal (2.1.0)'],
    ['name:J?hn*', startsWithJohn, '? matches one character'],
    ['-name:John*', allExcept(startsWithJohn), 'negated wildcard'],
    ['text:*second*', ['Line Breaks'], 'contains in a value with line breaks'],
    ['text:first*', ['Line Breaks'], 'starts with in a value with line breaks'],
    ['text:*line?second*', ['Line Breaks'], '? matches a line break'],
    ['text:"*line second*"', [], 'a line break is no whitespace'],
    ['registered:20140420T004427000\\+0200', ['John W. Dowe'], 'date with time zone offset'],
    ['registered:"2014-04-20T00:44:27+02:00"', ['John W. Dowe'], 'ISO date with time zone offset'],
    ['registered:20140419T224427000Z', ['John W. Dowe'], 'date in UTC'],
    ['registered:2014-04-19T22\\:44\\:27Z', ['John W. Dowe'], 'ISO date in UTC'],
    ['registered:[2014-04-20T00:00:00Z TO 2014-04-22T23:59:59Z]', ['John Dowe', 'Jane Dowe'], 'date range'],
    ['registered:[2014-04-20T00\\:00\\:00+02\\:00 TO 2014-04-21T00\\:00\\:00+02\\:00]', ['John W. Dowe', 'John Dowe'], 'date range with time zone offset'],
  ]
  let collection: Collection

  beforeAll(async () => {
    collection = await filled('search-cases', documents.map(document => ({ ...document })))
  })

  // the table of the driver, with its case-insensitive wildcards (`filterCaseInsensitive=true` since 2.0.0)
  it.each(cases)('%s (%s)', async (query, expected) => {
    const result = await collection.find(luceneToFilter(query, 'nickname', { caseInsensitive: true })).toArray()
    expect(result.map(document => document.name as string).sort()).toEqual([...expected].sort())
  })

  // 2.0.0: wildcards are case-sensitive by default, `john dowe` is no longer found by John*
  const startsWithCapitalJohn = startsWithJohn.filter(name => name !== 'john dowe')
  const caseSensitive: Array<[string, string[]]> = [
    ['name:John*', startsWithCapitalJohn],
    ['name:john*', ['john dowe']],
    ['name:*Dowe', ['John W. Dowe', 'JohnDowe', 'John Dowe', 'Big John W. Dowe', 'Jane Dowe']],
    ['name:John*Dowe', ['John W. Dowe', 'JohnDowe', 'John Dowe']],
    ['name:J?hn*', startsWithCapitalJohn],
    ['-name:John*', allExcept(startsWithCapitalJohn)],
    ['name:"John Dowe"', ['John Dowe']],
  ]
  it.each(caseSensitive)('case-sensitive by default: %s', async (query, expected) => {
    const result = await collection.find(luceneToFilter(query, 'nickname')).toArray()
    expect(result.map(document => document.name as string).sort()).toEqual([...expected].sort())
  })
})

describe('escaped characters (LuceneEscapeSearchSuite)', () => {
  const documents = [
    { label: 'Mary-Jane Smith', name: 'Mary-Jane Smith' },
    { label: 'Mary-Jane', name: 'Mary-Jane' },
    { label: 'Peter', name: 'Peter' },
    { label: '100*', name: '100*' },
    { label: '1000', name: '1000' },
    { label: 'a?b', name: 'a?b' },
    { label: 'axb', name: 'axb' },
    { label: 'a.b', name: 'a.b' },
    { label: 'a+b@example.com', mail: 'a+b@example.com' },
    { label: 'aab@example.com', mail: 'aab@example.com' },
    { label: 'x@my-company.org', mail: 'x@my-company.org' },
    { label: 'x@my-companyXorg', mail: 'x@my-companyXorg' },
    { label: '+15551234', phone: '+15551234' },
    { label: '0015551234', phone: '0015551234' },
    { label: 'C\\temp', path: 'C\\temp' },
    { label: 'Ctemp', path: 'Ctemp' },
    { label: 'D\\temp\\', path: 'D\\temp\\' },
  ]
  const allLabels = documents.map(document => document.label)
  const allExcept = (labels: string[]) => allLabels.filter(label => !labels.includes(label))
  const cases: Array<[string, string[]]> = [
    ['name:*Mary\\-Jane*', ['Mary-Jane Smith', 'Mary-Jane']],
    ['mail:*a\\+b@example.com*', ['a+b@example.com']],
    ['mail:*@my\\-company.org', ['x@my-company.org']],
    ['phone:*\\+1555*', ['+15551234']],
    ['name:*100\\**', ['100*']],
    ['name:*a\\?b*', ['a?b']],
    ['name:*a?b*', ['a?b', 'axb', 'a.b']],
    ['name:*a.b*', ['a.b']],
    ['path:*C\\\\temp*', ['C\\temp']],
    ['NOT name:*Mary\\-Jane*', allExcept(['Mary-Jane Smith', 'Mary-Jane'])],
    ['-name:*Mary\\-Jane*', allExcept(['Mary-Jane Smith', 'Mary-Jane'])],
    // 2.0.0: case-sensitive by default (see below for filterCaseInsensitive)
    ['name:*mary\\-jane*', []],
    ['name:*MARY\\-JANE*', []],
    ['name:(*Mary\\-Jane* OR Peter)', ['Mary-Jane Smith', 'Mary-Jane', 'Peter']],
    ['name:Mary\\-Jane* AND NOT name:*Smith', ['Mary-Jane']],
    ['name:Mary\\-Ja*', ['Mary-Jane Smith', 'Mary-Jane']],
    ['name:100\\**', ['100*']],
    ['path:C\\\\te*', ['C\\temp']],
    ['-name:Mary\\-Ja*', allExcept(['Mary-Jane Smith', 'Mary-Jane'])],
    ['name:Mary\\-Jane', ['Mary-Jane']],
    ['name:100\\*', ['100*']],
    ['path:C\\\\temp', ['C\\temp']],
    // 2.1.0: quoted values are exact, also with * and ?
    ['name:"100*"', ['100*']],
    ['name:"100\\**"', []],
    ['name:"*a?b*"', []],
    ['name:"a?b"', ['a?b']],
    ['path:"*C\\\\temp*"', []],
    ['path:"C\\\\temp"', ['C\\temp']],
  ]
  let collection: Collection

  beforeAll(async () => {
    collection = await filled('escape-cases', documents.map(document => ({ ...document })))
  })

  it.each(cases)('%s', async (query, expected) => {
    const result = await collection.find(luceneToFilter(query, 'label')).toArray()
    expect(result.map(document => document.label as string).sort()).toEqual([...expected].sort())
  })

  it('ignores the case of escaped patterns with caseInsensitive', async () => {
    for (const query of ['name:*mary\\-jane*', 'name:*MARY\\-JANE*', 'name:MARY\\-ja*']) {
      const result = await collection.find(luceneToFilter(query, 'label', { caseInsensitive: true })).toArray()
      expect(result.map(document => document.label as string).sort(), query).toEqual(['Mary-Jane', 'Mary-Jane Smith'])
    }
  })
})

/**
 * Lucene's own result for a value that is indexed as one term (a `StringField`, like in `LuceneConformanceSuite`): exact terms,
 * case-sensitive wildcards on the whole value, prefixes, boolean clauses with Lucene's rules.
 */
function luceneMatches(query: LuceneQuery, value: string): boolean {
  switch (query.type) {
    case 'boolean': {
      const must = query.clauses.filter(clause => clause.occur === 'MUST')
      const should = query.clauses.filter(clause => clause.occur === 'SHOULD')
      const mustNot = query.clauses.filter(clause => clause.occur === 'MUST_NOT')
      // a group of prohibited clauses only matches everything except them (the rule of the converter, like Elasticsearch and Solr;
      // Lucene itself matches nothing)
      return must.every(clause => luceneMatches(clause.query, value))
        && !mustNot.some(clause => luceneMatches(clause.query, value))
        && (must.length > 0 || should.length === 0 || should.some(clause => luceneMatches(clause.query, value)))
    }
    case 'term':
      return (query.text.includes('*') ? query.text.replace(/\\(.)/g, '$1') : query.text) === value
    case 'prefix':
      return value.startsWith(query.text)
    case 'wildcard': {
      let pattern = ''
      const text = query.text
      for (let index = 0; index < text.length; index += 1) {
        const char = text[index]!
        if (char === '\\' && index + 1 < text.length) {
          index += 1
          pattern += text[index]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        }
        else if (char === '*') {
          pattern += '.*'
        }
        else if (char === '?') {
          pattern += '.'
        }
        else {
          pattern += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        }
      }
      return new RegExp(`^${pattern}$`, 'su').test(value)
    }
    case 'matchAll':
    case 'exists':
      return true
    case 'range':
      return false
    case 'unsupported':
      throw new Error(query.description)
  }
}

describe('same result as Lucene (LuceneConformanceSuite)', () => {
  const values = ['mary-jane smith', 'mary-jane', 'maryjane', 'a+b@example.com', 'aab@example.com', 'ab@example.com', 'x@my-company.org', 'x@my-companyxorg',
    '+15551234', '0015551234', '100*', '1000', '100', '100**', 'a?b', 'axb', 'a.b', 'ab', 'a b', 'a\\b', 'c\\temp', 'ctemp', 'd\\temp\\', '\\', '(1+1):2',
    'a[b]c', 'a{b}c', 'a^b', 'a$b', 'a|b', 'a||b', 'a&b', 'a&&b', 'a/b', 'path/to/file', 'a~b', 'a!b', 'a"b', 'a:b', 'a=b', 'a<b>', 'a#b', 'a%b', 'a\'b',
    'a,b', 'a;b', 'x', '', 'line\nbreak', 'tab\tx', '😀', 'a😀b', 'café', 'a*b*c', 'a**b', 'a-b-c']
  const queries = [String.raw`value:*mary\-jane*`, String.raw`value:mary\-jane*`, String.raw`value:*\-jane`, String.raw`value:*a\+b@example.com*`,
    String.raw`value:*@my\-company.org`, String.raw`value:*\+1555*`, String.raw`value:\+1555*`, String.raw`value:*100\**`, String.raw`value:100\**`,
    String.raw`value:100\*?`, String.raw`value:*\*\**`, String.raw`value:*a\?b*`, String.raw`value:a\??`, String.raw`value:*\\*`, String.raw`value:*\\temp*`,
    String.raw`value:c\\te*`, String.raw`value:*temp\\`, String.raw`value:\\*`, String.raw`value:*\(1\+1\)*`, String.raw`value:\(1\+1\)\:*`,
    String.raw`value:*\[b\]*`, String.raw`value:a\{b\}*`, String.raw`value:a\^*`, String.raw`value:a$*`, String.raw`value:*\|*`, String.raw`value:a\|\|*`,
    String.raw`value:*\&*`, String.raw`value:a\&\&?`, String.raw`value:*\/*`, String.raw`value:path\/*`, String.raw`value:*\/file`, String.raw`value:a\~*`,
    String.raw`value:a\!*`, String.raw`value:*\"*`, String.raw`value:*\:*`, String.raw`value:a=*`, String.raw`value:a<*`, String.raw`value:a#*`,
    String.raw`value:a%*`, String.raw`value:a'*`, String.raw`value:a,*`, String.raw`value:a;*`, String.raw`value:*\ *`, String.raw`value:a\ ?`,
    String.raw`value:\m\a\r\y*`, String.raw`value:*é`, String.raw`value:a?b`, String.raw`value:a??`, String.raw`value:?`, String.raw`value:??`,
    String.raw`value:*`, String.raw`value:a*b*c`, String.raw`value:a*b`, String.raw`value:*a.b*`, String.raw`value:*.org`, String.raw`value:line?break`,
    String.raw`value:*break`, String.raw`value:tab?x`, String.raw`value:a?b*`, String.raw`value:caf?`, String.raw`value:*-b-*`, String.raw`value:mary\-jane`,
    String.raw`value:a\+b@example.com`, String.raw`value:100\*`, String.raw`value:100\*\*`, String.raw`value:a\?b`, String.raw`value:a\\b`, String.raw`value:\\`,
    String.raw`value:d\\temp\\`, String.raw`value:\(1\+1\)\:2`, String.raw`value:a\[b\]c`, String.raw`value:a\{b\}c`, String.raw`value:a\^b`,
    String.raw`value:a\|\|b`, String.raw`value:a\&\&b`, String.raw`value:a\/b`, String.raw`value:a\~b`, String.raw`value:a\!b`, String.raw`value:a\"b`,
    String.raw`value:a\:b`, String.raw`value:a\ b`, String.raw`value:café`, String.raw`value:100`, String.raw`value:\+15551234`, String.raw`value:a-b-c`,
    String.raw`value:mary\-jane* AND value:*smith`, String.raw`value:*\+1555* OR value:100\*`,
    // boolean rules (2.0.0): optional clauses next to required ones, prohibited groups, prohibited clauses only
    String.raw`value:a* AND value:*b OR value:x`, String.raw`value:x OR value:a* AND value:*b`, String.raw`value:a* AND -value:ab`,
    String.raw`-(value:a* AND value:*b)`, String.raw`-(value:a* OR value:x)`, String.raw`value:x value:ab -value:ab`, String.raw`-value:a*`,
    String.raw`(value:a* OR value:x) AND -value:a?b`, String.raw`value:a* -(value:*b value:*c)`, String.raw`+value:100 (value:x value:ab)`,
    String.raw`(value:a* AND value:*b) OR (value:mary* AND -value:*smith)`, String.raw`value:a* AND (value:*b OR value:*c) AND NOT value:a\+b*`]
  let collection: Collection

  beforeAll(async () => {
    collection = await filled('lucene-conformance', values.map((value, id) => ({ id, value })))
  })

  it.each(queries)('%s', async (query) => {
    const parsed = parseLuceneQuery(query, 'value')
    const expected = values.filter(value => luceneMatches(parsed, value))
    const filter = luceneToFilter(query, 'value', { searchWithValueAndString: true })
    const result = (await collection.find(filter).sort({ id: 1 }).toArray()).map(document => document.value as string)
    expect(result).toEqual(expected)
  })

  it('finds every value by at least one query', () => {
    const found = new Set(queries.flatMap(query => values.filter(value => luceneMatches(parseLuceneQuery(query, 'value'), value))))
    expect(values.filter(value => !found.has(value))).toEqual([])
  })
})

// mongocamp-server `tests/LuceneFilterSuite.scala` and `tests/LuceneFilterLeftoversSuite.scala`, through the filter parameter of the routes
describe('index use of wildcards (2.0.0)', () => {
  let collection: Collection

  beforeAll(async () => {
    collection = await filled('lucene-index', Array.from({ length: 2000 }, (_, index) => ({ name: `name${index}`, other: index })))
    await collection.createIndex({ name: 1 })
  })

  async function keysExamined(filter: Document) {
    const explain = await collection.find(filter).explain('executionStats')
    return { keys: explain.executionStats.totalKeysExamined as number, returned: explain.executionStats.nReturned as number, plan: JSON.stringify(explain.queryPlanner.winningPlan) }
  }

  it('answers a case-sensitive prefix with index bounds, a case-insensitive one scans the index', async () => {
    const sensitive = await keysExamined(filterParameter('name:name12*'))
    expect(sensitive.plan).toContain('IXSCAN')
    expect(sensitive.returned).toBe(111)
    expect(sensitive.keys).toBeLessThanOrEqual(112)
    const insensitive = await keysExamined(filterParameter('name:name12*', { caseInsensitive: true }))
    expect(insensitive.returned).toBe(111)
    expect(insensitive.keys).toBe(2000)
  })

  it('uses the bounds of the literal start of a wildcard in the middle', async () => {
    const middle = await keysExamined(filterParameter('name:name1*5'))
    expect(middle.returned).toBe(111)
    expect(middle.keys).toBeLessThanOrEqual(1112)
  })
})

describe('filter parameter of the server on documents', () => {
  let collection: Collection
  const ids = async (filter: string) =>
    (await collection.find(convertFields(filterParameter(filter))).toArray()).map(document => String(document.id)).sort()

  beforeAll(async () => {
    collection = await filled('lucene-leftovers', [
      { id: 1, n: 10, city: 'a', word: 'plain' },
      { id: 2, n: 10, city: 'b', word: 'plane' },
      { id: 3, n: 20, city: 'a', word: 'plant' },
      { id: 4, n: 20, city: 'b', word: 'New York' },
      { id: 5, city: 'x:y' },
      { id: 6, city: 'a/b' },
    ])
  })

  it('matches quoted values with a colon or a slash', async () => {
    expect(await ids('city:"x:y"')).toEqual(['5'])
    expect(await ids('city:"a/b"')).toEqual(['6'])
  })

  it('converts open ranges, comparison operators and exists', async () => {
    expect(await ids('n:[15 TO *]')).toEqual(['3', '4'])
    expect(await ids('n:[* TO 15]')).toEqual(['1', '2'])
    expect(await ids('n:>=20')).toEqual(['3', '4'])
    expect(await ids('n:>10')).toEqual(['3', '4'])
    expect(await ids('_exists_:n')).toEqual(['1', '2', '3', '4'])
    expect(await ids('-_exists_:zzz')).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('combines single terms and OR', async () => {
    expect(await ids('-n:10')).toEqual(['3', '4', '5', '6'])
    expect(await ids('NOT n:10')).toEqual(['3', '4', '5', '6'])
    expect(await ids('n:10 AND NOT city:a')).toEqual(['2'])
    expect(await ids('(n:10 OR n:20) AND city:a')).toEqual(['1', '3'])
    expect(await ids('-(n:10 OR city:a)')).toEqual(['4', '5', '6'])
    expect(await ids('n:(10 OR 20)')).toEqual(['1', '2', '3', '4'])
  })

  it('negates an AND group as a whole', async () => {
    // 2.0.0: "not both" (the driver negated every term of the group and gave 4, 5, 6)
    expect(await ids('-(n:10 AND city:a)')).toEqual(['2', '3', '4', '5', '6'])
  })

  it('matches numbers by their decimal text with wildcards (2.0.0, the driver matched no number)', async () => {
    expect(await ids('n:1*')).toEqual(['1', '2'])
    expect(await ids('n:2?')).toEqual(['3', '4'])
    expect(await ids('n:*0')).toEqual(['1', '2', '3', '4'])
    expect(await ids('-n:1*')).toEqual(['3', '4', '5', '6'])
    const numbers = await filled('lucene-number-wildcards', [
      { id: 1, v: new Int32(123) },
      { id: 2, v: Long.fromString('1234567890123') },
      { id: 3, v: new Double(1.5) },
      { id: 4, v: Decimal128.fromString('12.50') },
      { id: 5, v: '123abc' },
      { id: 6, v: new Date('2012-01-01T00:00:00Z') },
      { id: 7, v: { nested: 1 } },
      { id: 8, v: [12] },
    ])
    const found = async (filter: string) => (await numbers.find(filterParameter(filter)).toArray()).map(document => String(document.id)).sort()
    expect(await found('v:12*')).toEqual(['1', '2', '4', '5'])
    expect(await found('v:1.5')).toEqual(['3'])
    expect(await found('v:*.5*')).toEqual(['3', '4'])
    // a date is no number, an object or array is skipped without an error
    expect(await found('v:201*')).toEqual([])
  })

  it('takes an empty or blank filter as no filter (2.0.0, the driver answered 400)', async () => {
    expect(await ids('')).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(await ids('   ')).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('searches text wildcards and phrases', async () => {
    expect(await ids('word:pla*')).toEqual(['1', '2', '3'])
    expect(await ids('word:pla?e')).toEqual(['2'])
    expect(await ids('word:"New York"')).toEqual(['4'])
    expect(await ids('word:New')).toEqual([])
    expect(await ids('city:A')).toEqual([])
  })

  it('respects inclusive and exclusive range bounds', async () => {
    expect(await ids('n:[10 TO 20}')).toEqual(['1', '2'])
    expect(await ids('n:{10 TO 20]')).toEqual(['3', '4'])
    expect(await ids('n:{10 TO 20}')).toEqual([])
    expect(await ids('NOT n:[10 TO 10]')).toEqual(['3', '4', '5', '6'])
  })

  it('converts an id that looks like an ObjectId', async () => {
    const { insertedId } = await collection.insertOne({ id: 7 })
    expect(await ids(`_id:${insertedId.toHexString()}`)).toEqual(['7'])
    // 3.0.0: a hex prefix is an ObjectId range; a full id with * too
    expect(await ids(`_id:${insertedId.toHexString().slice(0, 20)}*`)).toContain('7')
    expect(await ids(`_id:${insertedId.toHexString()}*`)).toEqual(['7'])
    expect(await ids(`-_id:${insertedId.toHexString()}*`)).not.toContain('7')
  })
})
