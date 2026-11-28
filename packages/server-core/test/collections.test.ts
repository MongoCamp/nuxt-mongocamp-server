import { randomBytes } from 'node:crypto'
import { Long, MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkSource, fullName, parseCollectionName, resolveTarget } from '../src/collections/names'
import { checkForCreate, checkForModify, emptyOptions, parseOptions, readCollectionOptions } from '../src/collections/options'
import { analyzeSchema, columnNames, flattenFields, jsonSchemaOf } from '../src/collections/schema'
import { MongocampError } from '../src/http/errors'

// ported from mongocamp-server `service/CollectionNameServiceSuite.scala`

const prefix = 'mc_'
const target = (source: string, name: string) => resolveTarget(parseCollectionName(source), name, 'test', prefix)

function refused(body: () => unknown, code = 4007) {
  try {
    body()
    expect.unreachable()
  }
  catch (error) {
    expect(error).toBeInstanceOf(MongocampError)
    expect((error as MongocampError).status).toBe(400)
    expect((error as MongocampError).code).toBe(code)
  }
}

describe('collection names', () => {
  it('parses collections of the default and of another database', () => {
    expect(parseCollectionName('accounts')).toEqual({ name: 'accounts' })
    expect(parseCollectionName('geodata:locations')).toEqual({ database: 'geodata', name: 'locations' })
    expect(fullName(parseCollectionName('geodata:locations'))).toBe('geodata:locations')
  })

  it('puts the target into the database of the source', () => {
    expect(target('accounts', 'people')).toEqual({ database: undefined, name: 'people' })
    expect(target('geodata:locations', 'places')).toEqual({ database: 'geodata', name: 'places' })
    expect(fullName(target('geodata:locations', 'geodata:places'))).toBe('geodata:places')
    expect(target('accounts', 'test:people')).toEqual({ database: undefined, name: 'people' })
  })

  it('refuses another database and names that are not allowed', () => {
    refused(() => target('geodata:locations', 'other:places'))
    refused(() => target('accounts', 'other:people'))
    for (const name of ['', '   ', 'a$b', 'x'.repeat(121), 'system.views', 'mc_users', 'docs.files', 'docs.chunks', 'a\u0000b']) {
      refused(() => target('accounts', name))
    }
    refused(() => target('accounts', 'accounts'))
    refused(() => target('geodata:locations', 'geodata:locations'))
  })

  it('accepts names with a dot and a dash', () => {
    expect(target('accounts', 'my-data.2024').name).toBe('my-data.2024')
  })

  it('refuses sources that belong to the server or to a bucket', () => {
    for (const name of ['mc_users', 'system.views', 'sample-files.files', 'sample-files.chunks', 'geodata:mc_jobs']) {
      refused(() => checkSource(parseCollectionName(name), prefix))
    }
    checkSource(parseCollectionName('accounts'), prefix)
  })
})

describe('collection options', () => {
  it('reads the body and checks it for the creation and the change', () => {
    const capped = readCollectionOptions({ capped: true, sizeInBytes: 4096, maxDocuments: 5 })
    checkForCreate(capped)
    refused(() => checkForCreate(readCollectionOptions({ capped: true })), 4009)
    refused(() => checkForCreate(readCollectionOptions({ sizeInBytes: 100 })), 4009)
    refused(() => checkForCreate(readCollectionOptions({ validationLevel: 'hard' })), 4009)
    refused(() => checkForCreate(readCollectionOptions({ collation: { locale: ' ' } })), 4009)
    refused(() => checkForCreate(readCollectionOptions({ collation: { locale: 'de', strength: 6 } })), 4009)
    refused(() => checkForModify(readCollectionOptions({})), 4009)
    refused(() => checkForModify(readCollectionOptions({ capped: true })), 4009)
    checkForModify(readCollectionOptions({ validationAction: 'warn' }))
    checkForCreate(emptyOptions)
    expect(() => readCollectionOptions({ capped: 'yes' })).toThrow('Invalid value for: body')
  })

  it('reads the options of a listCollections entry', () => {
    expect(parseOptions({ name: 'x', options: { capped: true, size: 4096, max: Long.fromNumber(5), collation: { locale: 'de', strength: 2 } } })).toEqual({
      capped: true,
      sizeInBytes: 4096,
      maxDocuments: 5,
      validator: null,
      validationLevel: null,
      validationAction: null,
      collation: { locale: 'de', strength: 2, caseLevel: null, numericOrdering: null },
    })
    expect(parseOptions({ name: 'x' }).capped).toBe(false)
  })
})

describe('schema analysis (SchemaService)', () => {
  const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
  const client = new MongoClient(mongoUrl)
  const db = client.db(`mongocamp_unit_${randomBytes(4).toString('hex')}`)
  const people = db.collection('people')

  beforeAll(async () => {
    await client.connect()
    await people.insertMany([
      { name: 'a', age: Long.fromNumber(1), address: { city: 'x', zip: 1 }, tags: ['a', 'b'], when: new Date() },
      { name: 'b', age: 'two', address: { city: 'y' }, tags: [{ label: 'l' }] },
    ])
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
  })

  it('counts the types per path with the shares of the parent', async () => {
    const analysis = await analyzeSchema(people, 3)
    expect([analysis.count, analysis.sample, analysis.percentageOfAnalysed]).toEqual([2, 2, 1])
    const name = analysis.fields.find(field => field.name === 'name')!
    expect(name).toMatchObject({ fullName: 'name', count: 2, percentageOfParent: 1 })
    expect(name.fieldTypes).toEqual([{ fieldType: 'string', count: 2, percentageOfParent: 1 }])
    const age = analysis.fields.find(field => field.name === 'age')!
    expect(age.fieldTypes.map(type => [type.fieldType, type.count])).toEqual([['long', 1], ['string', 1]])
    const address = analysis.fields.find(field => field.name === 'address')!
    expect(address.subFields.map(field => [field.name, field.fullName, field.percentageOfParent])).toEqual([['city', 'address.city', 1], ['zip', 'address.zip', 0.5]])
    const tags = analysis.fields.find(field => field.name === 'tags')!
    expect(tags.subFields[0]?.name).toBe('[array element]')
  })

  it('flattens the fields to paths', async () => {
    const paths = flattenFields((await analyzeSchema(people, 3)).fields).map(field => field.path)
    expect(paths).toEqual(expect.arrayContaining(['_id', 'name', 'age', 'address', 'address.city', 'address.zip', 'tags', 'tags[]', 'tags[].label', 'when']))
  })

  it('builds a JSON schema with definitions for the objects', async () => {
    const schema = jsonSchemaOf('people', await analyzeSchema(people, 3))
    expect(schema.$ref).toBe('#/definitions/People')
    const definition = schema.definitions.People!
    expect(definition.required).toEqual(expect.arrayContaining(['_id', 'name', 'age', 'address', 'tags']))
    expect(definition.required).not.toContain('when')
    expect(definition.properties.name).toEqual({ type: 'string' })
    expect(definition.properties.when).toEqual({ type: 'string', format: 'date-time' })
    expect(definition.properties.age).toEqual({ oneOf: [{ type: 'integer' }, { type: 'string' }] })
    expect(definition.properties.address).toEqual({ type: 'object', $ref: '#/definitions/Address' })
    expect(schema.definitions.Address?.properties.zip).toEqual({ type: 'integer' })
    // the type of the id stays `objectId`, like in the Scala server
    expect(definition.properties._id).toEqual({ type: 'objectId' })
  })

  it('lists the column names', async () => {
    expect((await columnNames(people)).sort()).toEqual(['_id', 'address', 'age', 'name', 'tags', 'when'])
    expect(await columnNames(db.collection('empty'))).toEqual([])
  })
})
