import { Decimal128, Int32, Long, ObjectId } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { afterFilter, cursorProjection, cursorSort, decodeCursor, encodeCursor, stripAdded } from '../src/http/cursor'
import type { MongocampError } from '../src/http/errors'
import { paginationHeaders, paginationInfo, readPaging } from '../src/http/paging'

function expectDecodeFailure(run: () => unknown, message = 'Invalid value for: query parameter after') {
  try {
    run()
    expect.unreachable()
  }
  catch (error) {
    expect((error as MongocampError).status).toBe(400)
    expect((error as MongocampError).message).toBe(message)
  }
}

describe('cursor paging', () => {
  it('ends the sort with _id unless it is part of it', () => {
    expect(cursorSort({})).toEqual([['_id', 1]])
    expect(cursorSort({ age: -1, name: 1 })).toEqual([['age', -1], ['name', 1], ['_id', 1]])
    expect(cursorSort({ _id: -1, age: 1 })).toEqual([['_id', -1], ['age', 1]])
  })

  it('round-trips the sort values with their BSON types', () => {
    const sort = cursorSort({ 'when': 1, 'big': -1, 'price': 1, 'nested.name': 1 })
    const id = new ObjectId()
    const when = new Date('2026-11-29T10:00:00.123Z')
    const document = { _id: id, when, big: Long.fromString('9007199254740993'), price: Decimal128.fromString('1.10'), nested: { name: 'x' } }
    const token = encodeCursor(sort, document)
    expect(token).toMatch(/^[\w-]+$/)
    const values = decodeCursor(token, sort)
    expect(values[0]).toEqual(when)
    expect((values[1] as Long).toString()).toBe('9007199254740993')
    expect((values[2] as Decimal128).toString()).toBe('1.10')
    expect(values[3]).toBe('x')
    expect((values[4] as ObjectId).equals(id)).toBe(true)
  })

  it('takes a missing sort value as null', () => {
    const sort = cursorSort({ missing: 1 })
    expect(decodeCursor(encodeCursor(sort, { _id: 1 }), sort)).toEqual([null, new Int32(1)])
  })

  it('refuses a token that is broken or belongs to another sort', () => {
    const token = encodeCursor(cursorSort({ a: 1 }), { _id: 1, a: 2 })
    expectDecodeFailure(() => decodeCursor('not a token', cursorSort({ a: 1 })))
    expectDecodeFailure(() => decodeCursor(Buffer.from('{"s":1}').toString('base64url'), cursorSort({ a: 1 })))
    expectDecodeFailure(() => decodeCursor(token, cursorSort({ a: -1 })))
    expectDecodeFailure(() => decodeCursor(token, cursorSort({ b: 1 })))
  })

  it('builds the range after the last row for mixed directions', () => {
    expect(afterFilter([['_id', 1]], [5])).toEqual({ _id: { $gt: 5 } })
    expect(afterFilter([['age', -1], ['_id', 1]], [30, 7])).toEqual({
      $or: [
        { $or: [{ age: { $lt: 30 } }, { age: null }] },
        { $and: [{ age: 30 }, { _id: { $gt: 7 } }] },
      ],
    })
  })

  it('handles null as the smallest value', () => {
    // ascending after null: all non-null values, then the ties on null
    expect(afterFilter([['a', 1], ['_id', 1]], [null, 3])).toEqual({ $or: [{ a: { $ne: null } }, { $and: [{ a: null }, { _id: { $gt: 3 } }] }] })
    // descending after null: nothing is smaller, only the ties
    expect(afterFilter([['a', -1], ['_id', 1]], [null, 3])).toEqual({ $and: [{ a: null }, { _id: { $gt: 3 } }] })
  })

  it('adds hidden sort fields to an inclusion projection and strips them again', () => {
    const sort = cursorSort({ 'age': 1, 'address.city': 1 })
    const projection = { name: 1, address: 1 }
    const read = cursorProjection(projection, sort)
    expect(read).toEqual({ projection: { name: 1, address: 1, age: 1 }, added: ['age'] })
    expect(stripAdded({ _id: 1, name: 'n', age: 3, address: { city: 'c' } }, read.added, projection)).toEqual({ _id: 1, name: 'n', address: { city: 'c' } })

    const nested = cursorProjection({ 'name': 1, 'address.zip': 1 }, sort)
    expect(nested.added).toEqual(['age', 'address.city'])
    expect(stripAdded({ _id: 1, name: 'n', age: 3, address: { zip: 'z', city: 'c' } }, nested.added, { 'name': 1, 'address.zip': 1 }))
      .toEqual({ _id: 1, name: 'n', address: { zip: 'z' } })

    const noId = cursorProjection({ name: 1, _id: 0 }, cursorSort({}))
    expect(noId).toEqual({ projection: { name: 1 }, added: ['_id'] })
    expect(stripAdded({ _id: 1, name: 'n' }, noId.added, { name: 1, _id: 0 })).toEqual({ name: 'n' })
  })

  it('removes sort fields from an exclusion projection and strips them again', () => {
    const projection = { 'age': 0, 'address.city': 0, 'secret': 0 }
    const read = cursorProjection(projection, cursorSort({ 'age': 1, 'address.city': -1 }))
    expect(read).toEqual({ projection: { secret: 0 }, added: ['age', 'address.city'] })
    expect(stripAdded({ _id: 1, name: 'n', age: 3, address: { city: 'c', zip: 'z' } }, read.added, projection)).toEqual({ _id: 1, name: 'n', address: { zip: 'z' } })
  })

  it('leaves an empty projection alone', () => {
    expect(cursorProjection({}, cursorSort({ a: 1 }))).toEqual({ projection: {}, added: [] })
  })

  it('reads after from the query, empty for the first page, never together with page', () => {
    expect(readPaging(new URLSearchParams('after=')).after).toBe('')
    expect(readPaging(new URLSearchParams('after=abc&rowsPerPage=5'))).toEqual({ rowsPerPage: 5, page: undefined, after: 'abc' })
    expect(readPaging(new URLSearchParams('rowsPerPage=5')).after).toBeUndefined()
    expectDecodeFailure(() => readPaging(new URLSearchParams('after=&page=2')), 'page and after cannot be combined.')
  })

  it('writes the next cursor and no current page with cursor paging', () => {
    expect(paginationHeaders(paginationInfo(12, 5, undefined, 'tok'))).toEqual({
      'x-pagination-count-rows': '12',
      'x-pagination-rows-per-page': '5',
      'x-pagination-count-pages': '3',
      'x-pagination-next': 'tok',
    })
  })
})
