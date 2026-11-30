import { Int32, Long } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { AuthorizedUser } from '../src/auth/model'
import { decodeAny } from '../src/bson/json'
import { checkDeniedFilterOperators, checkDeniedOperators, checkMatchBefore, checkPipeline, referencedCollections, toBsonPipeline } from '../src/documents/pipeline-guard'
import { plainNumbers, projectionFromList, sortFromList } from '../src/documents/query'
import { MongocampError } from '../src/http/errors'

// ported from mongocamp-server `tests/AggregationGuardSuite.scala` (the unit part) and the helpers of the document routes

const denied = ['$function', '$accumulator', '$where', '$out', '$merge', '$currentOp', '$listSessions', '$collStats', '$indexStats']
const user = new AuthorizedUser({ userId: 'u', password: '', apiKey: null, roles: ['r'] }, [{
  name: 'r',
  isAdmin: false,
  collectionGrants: [
    { name: 'accounts', read: true, write: false, administrate: false, grantType: 'COLLECTION' },
    { name: 'users', read: true, write: false, administrate: false, grantType: 'COLLECTION' },
    { name: 'geodata:locations', read: true, write: false, administrate: false, grantType: 'COLLECTION' },
  ],
}])

function refused(body: () => void, code: number, text: string) {
  try {
    body()
    expect.unreachable()
  }
  catch (error) {
    expect(error).toBeInstanceOf(MongocampError)
    expect((error as MongocampError).status).toBe(403)
    expect((error as MongocampError).code).toBe(code)
    expect((error as MongocampError).message).toContain(text)
  }
}

describe('pipeline guard', () => {
  it('scans lists and maps of any depth for denied operators', () => {
    refused(() => checkDeniedOperators([{ stage: 'project', value: { a: [1, { b: [{ $function: 1 }] }] } }], ['$function']), 4031, '$function')
    checkDeniedOperators([{ stage: 'project', value: { a: [1, 2] } }], ['$function'])
    refused(() => checkDeniedOperators([{ stage: 'out', value: 'x' }], denied), 4031, '$out')
    refused(() => checkDeniedOperators([{ stage: '$merge', value: { into: 'x' } }], denied), 4031, '$merge')
    refused(() => checkDeniedOperators([{ stage: 'match', value: { $where: 'true' } }], denied), 4031, '$where')
    checkDeniedOperators([{ stage: 'out', value: 'x' }], [])
  })

  it('refuses denied operators in filters, projections and updates (2.5.0), at any depth', () => {
    const filterDenied = ['$where', '$function', '$accumulator']
    refused(() => checkDeniedFilterOperators([{ $where: 'true' }], filterDenied), 4031, '$where')
    refused(() => checkDeniedFilterOperators([{ $and: [{ a: 1 }, { $or: [{ $where: 'sleep(1)' }] }] }], filterDenied), 4031, '$where')
    refused(() => checkDeniedFilterOperators([{ $expr: { $function: { body: 'x', args: [], lang: 'js' } } }], filterDenied), 4031, '$function')
    refused(() => checkDeniedFilterOperators([{ tags: { $elemMatch: { $where: 'true' } } }], filterDenied), 4031, '$where')
    // a projection and an update are scanned too
    refused(() => checkDeniedFilterOperators([{}, { computed: { $function: {} } }], filterDenied), 4031, '$function')
    refused(() => checkDeniedFilterOperators([{ $set: { a: { $accumulator: {} } } }], filterDenied), 4031, '$accumulator')
    // a field named like an operator without "$", values that only contain the text, and an empty list are fine
    checkDeniedFilterOperators([{ where: 1, function: 'x', note: '$where' }, { list: ['$function'] }], filterDenied)
    checkDeniedFilterOperators([{ $where: 'true' }], [])
    // the names are accepted without "$" in the configuration
    refused(() => checkDeniedFilterOperators([{ $where: 'true' }], ['where']), 4031, '$where')
  })

  it('finds the collections that stages read, also nested', () => {
    const value = { $lookup: { from: 'a', as: 'x', pipeline: [{ $unionWith: 'b' }, { $unionWith: { coll: 'c' } }, { $graphLookup: { from: 'd' } }] } }
    expect(referencedCollections(value)).toEqual([{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }])
    expect(referencedCollections({ $lookup: { from: { db: 'other', coll: 'x' } } })).toEqual([{ unsupported: 'a reference to a collection of another database' }])
  })

  it('needs the read grant for every collection in the database of the request', () => {
    checkPipeline(user, 'accounts', [{ stage: 'lookup', value: { from: 'users' } }], denied)
    refused(() => checkPipeline(user, 'accounts', [{ stage: 'unionWith', value: 'mc_configuration' }], denied), 4032, 'not allowed to read the collection mc_configuration')
    refused(() => checkPipeline(user, 'geodata:locations', [{ stage: 'lookup', value: { from: 'accounts' } }], denied), 4032, 'accounts')
    refused(() => checkPipeline(user, 'accounts', [{ stage: 'lookup', value: { from: { db: 'x', coll: 'y' } } }], denied), 4032, 'not supported')
  })

  it('refuses a filter before a stage that has to be first, and builds the stages', () => {
    expect(() => checkMatchBefore([{ stage: 'geoNear', value: {} }])).toThrow(/\$geoNear/)
    checkMatchBefore([{ stage: 'match', value: {} }])
    checkMatchBefore([])
    expect(toBsonPipeline([{ stage: 'limit', value: 1 }, { stage: '$skip', value: 2 }])).toEqual([{ $limit: 1 }, { $skip: 2 }])
  })

  it('decodes stage values like documents, without converting wrappers', () => {
    const value = decodeAny({ at: '2026-03-29T00:30:00Z', n: 5, id: { $oid: '507f1f77bcf86cd799439011' } }) as Record<string, unknown>
    expect(value.at).toBeInstanceOf(Date)
    expect(value.n).toEqual(Long.fromNumber(5))
    expect(value.id).toEqual({ $oid: '507f1f77bcf86cd799439011' })
  })
})

describe('query helpers', () => {
  it('builds sort and projection from the query lists', () => {
    expect(sortFromList(['-age', 'name'])).toEqual({ age: -1, name: 1 })
    expect(projectionFromList(['name', 'age'])).toEqual({ name: 1, age: 1 })
  })

  it('turns number wrappers of a body into plain numbers for the driver', () => {
    expect(plainNumbers({ a: Long.fromNumber(-1), b: { c: new Int32(1) }, d: [Long.fromNumber(2)], e: 'x' })).toEqual({ a: -1, b: { c: 1 }, d: [2], e: 'x' })
  })
})
