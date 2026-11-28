import { describe, expect, it } from 'vitest'
import { MongocampError } from '../src/http/errors'
import { collation, createOptions, expireAfterSeconds, indexInfo, keysDocument, mongoIndex } from '../src/indexes/indexes'

// ported from mongocamp-server `service/IndexInfoServiceSuite.scala` and `service/IndexCreateServiceSuite.scala`
// (the documents are the ones that the database returns for listIndexes)

function refused(body: () => unknown): MongocampError {
  try {
    body()
  }
  catch (error) {
    expect(error).toBeInstanceOf(MongocampError)
    expect((error as MongocampError).status).toBe(400)
    expect((error as MongocampError).code).toBe(4006)
    return error as MongocampError
  }
  throw new Error('not refused')
}

describe('index details (IndexInfoService)', () => {
  it('keeps the keys of a compound index in the order of the index', () => {
    const index = indexInfo({ v: 2, key: { c: 1, b: -1, a: 1, z: 1, y: 1, x: -1 }, name: 'c_1_b_-1_a_1_z_1_y_1_x_-1' })
    expect(index.keys.map(key => [key.field, key.direction])).toEqual([['c', '1'], ['b', '-1'], ['a', '1'], ['z', '1'], ['y', '1'], ['x', '-1']])
    expect(index.version).toBe(2)
    expect([index.unique, index.sparse, index.hidden]).toEqual([false, false, false])
    expect(indexInfo({ v: 2, key: { b: 1, a: 1 }, name: 'mine' }).keys.map(key => key.field)).toEqual(['b', 'a'])
  })

  it('lists the fields and weights of a text index, not the internal keys', () => {
    const index = indexInfo({ v: 2, key: { _fts: 'text', _ftsx: 1 }, name: 'title_text_body_text', weights: { title: 10, body: 1 }, default_language: 'german', textIndexVersion: 3 })
    expect(index.keys).toEqual([{ field: 'title', direction: 'text' }, { field: 'body', direction: 'text' }])
    expect(index.weights).toEqual({ title: 10, body: 1 })
    expect(index.defaultLanguage).toBe('german')
    const compound = indexInfo({ v: 2, key: { category: 1, _fts: 'text', _ftsx: 1, created: -1 }, name: 'c', weights: { t1: 1, t2: 1 } })
    expect(compound.keys.map(key => [key.field, key.direction])).toEqual([['category', '1'], ['t1', 'text'], ['t2', 'text'], ['created', '-1']])
  })

  it('reads the options and the special key types, missing options are null', () => {
    const index = indexInfo({ v: 2, key: { email: 1 }, name: 'email_1', unique: true, sparse: true, hidden: true, expireAfterSeconds: 3600, partialFilterExpression: { active: true, age: { $gt: 18 } }, collation: { locale: 'de', strength: 2 } })
    expect([index.unique, index.sparse, index.hidden, index.expireAfterSeconds]).toEqual([true, true, true, 3600])
    expect(index.partialFilterExpression).toEqual({ active: true, age: { $gt: 18 } })
    expect(index.collation?.locale).toBe('de')
    expect(indexInfo({ v: 2, key: { loc: '2dsphere', name: 'hashed', legacy: '2d' }, name: 'special' }).keys.map(key => key.direction)).toEqual(['2dsphere', 'hashed', '2d'])
    const plain = indexInfo({ v: 2, key: { _id: 1 }, name: '_id_' })
    expect([plain.partialFilterExpression, plain.collation, plain.weights, plain.defaultLanguage, plain.expireAfterSeconds]).toEqual([null, null, null, null, null])
  })

  it('lists an index like the driver (MongoIndex)', () => {
    expect(mongoIndex({ v: 2, key: { _id: 1 }, name: '_id_' })).toMatchObject({ name: '_id_', fields: ['_id'], unique: true, version: 2, expire: false, expireAfterSeconds: -1, text: false })
    expect(mongoIndex({ v: 2, key: { _fts: 'text', _ftsx: 1 }, name: 't', weights: { a: 1 }, textIndexVersion: 3 })).toMatchObject({ fields: ['a'], text: true, unique: false })
    expect(mongoIndex({ v: 2, key: { at: 1 }, name: 'at_1', expireAfterSeconds: 90 })).toMatchObject({ expire: true, expireAfterSeconds: 90 })
  })
})

describe('index creation (IndexCreateService)', () => {
  it('accepts 1 or -1 in the keys of the older request, refuses any other direction', () => {
    expect(keysDocument({ a: 1, b: -1 }, undefined)).toEqual({ a: 1, b: -1 })
    expect(refused(() => keysDocument({ z: 5 }, undefined)).message).toContain('z')
    refused(() => keysDocument({ z: 0 }, undefined))
  })

  it('keeps the order of ordered keys and allows the key types', () => {
    const keys = keysDocument(undefined, [
      { field: 'c', direction: '1' },
      { field: 'b', direction: '-1' },
      { field: 't1', direction: 'text' },
      { field: 'loc', direction: '2dsphere' },
      { field: 'h', direction: 'hashed' },
    ])
    expect(Object.entries(keys)).toEqual([['c', 1], ['b', -1], ['t1', 'text'], ['loc', '2dsphere'], ['h', 'hashed']])
    refused(() => keysDocument(undefined, [{ field: 'a', direction: 'banana' }]))
    refused(() => keysDocument(undefined, [{ field: 'a', direction: '5' }]))
  })

  it('refuses no key, both kinds of keys, a field twice and an empty field; empty lists count as not sent', () => {
    refused(() => keysDocument(undefined, undefined))
    refused(() => keysDocument({}, []))
    refused(() => keysDocument({ a: 1 }, [{ field: 'b', direction: '1' }]))
    refused(() => keysDocument(undefined, [{ field: 'a', direction: '1' }, { field: 'a', direction: '-1' }]))
    refused(() => keysDocument(undefined, [{ field: ' ', direction: '1' }]))
    expect(Object.keys(keysDocument({}, [{ field: 'a', direction: '1' }]))).toEqual(['a'])
    expect(Object.keys(keysDocument({ a: 1 }, []))).toEqual(['a'])
  })

  it('checks a collation', () => {
    expect(collation({ locale: 'de', strength: 2, caseLevel: true, numericOrdering: true, caseFirst: 'upper' })).toEqual({ locale: 'de', strength: 2, caseLevel: true, numericOrdering: true, caseFirst: 'upper' })
    refused(() => collation({ strength: 2 }))
    refused(() => collation({ locale: 'de', strength: 9 }))
    refused(() => collation({ locale: 'de', caseFirst: 'sideways' }))
    refused(() => collation({ locale: 'de', unknown: 1 }))
    refused(() => collation({ locale: 'de', backwards: 'yes' }))
  })

  it('converts the options', () => {
    expect(createOptions({ sparse: true, hidden: true, weights: { a: 5 }, partialFilterExpression: { a: { $gt: 1 } }, defaultLanguage: 'de', expireAfter: '90s', name: 'n' }))
      .toEqual({ sparse: true, hidden: true, weights: { a: 5 }, partialFilterExpression: { a: { $gt: 1 } }, default_language: 'de', expireAfterSeconds: 90, name: 'n' })
    expect(expireAfterSeconds('15d')).toBe(1_296_000)
    expect(() => expireAfterSeconds('soon')).toThrow(MongocampError)
  })
})
