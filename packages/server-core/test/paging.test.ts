import { describe, expect, it } from 'vitest'
import type { MongocampError } from '../src/http/errors'
import { pagedPipeline } from '../src/documents/query'
import { paginateList, paginationHeaders, paginationInfo, readCountMode, readPaging, resolvePaging } from '../src/http/paging'

describe('paging (PagingFunctions, MongoPaginatedFilter)', () => {
  it('reads rowsPerPage and page from the query', () => {
    expect(readPaging(new URLSearchParams('rowsPerPage=10&page=3'))).toEqual({ rowsPerPage: 10, page: 3 })
    expect(readPaging(new URLSearchParams(''))).toEqual({ rowsPerPage: undefined, page: undefined })
  })

  it('refuses values that are not whole numbers as decode failure', () => {
    try {
      readPaging(new URLSearchParams('page=abc'))
      expect.unreachable()
    }
    catch (error) {
      expect((error as MongocampError).status).toBe(400)
      expect((error as MongocampError).code).toBe(4001)
      expect((error as MongocampError).message).toBe('Invalid value for: query parameter page')
    }
  })

  it('uses 100 rows and the first page by default, pages start at 1', () => {
    expect(resolvePaging({})).toEqual({ rows: 100, page: 1, skip: 0 })
    expect(resolvePaging({ rowsPerPage: 10, page: 3 })).toEqual({ rows: 10, page: 3, skip: 20 })
    expect(() => resolvePaging({ rowsPerPage: 0 })).toThrow('rows per page must be greater then 0.')
    expect(() => resolvePaging({ page: 0 })).toThrow('page must be greater then 0.')
  })

  it('counts the pages and writes the headers', () => {
    const info = paginationInfo(201, 20, 2)
    expect(info).toEqual({ allCount: 201, perPage: 20, page: 2, pagesCount: 11 })
    expect(paginationHeaders(info)).toEqual({
      'x-pagination-count-rows': '201',
      'x-pagination-rows-per-page': '20',
      'x-pagination-current-page': '2',
      'x-pagination-count-pages': '11',
    })
  })

  it('pages a list in memory', () => {
    const { items, info } = paginateList([1, 2, 3, 4, 5], { rowsPerPage: 2, page: 3 })
    expect(items).toEqual([5])
    expect(info).toEqual({ allCount: 5, perPage: 2, page: 3, pagesCount: 3 })
  })

  it('reads the count mode, exact by default', () => {
    expect(readCountMode(new URLSearchParams(''))).toBe('exact')
    expect(readCountMode(new URLSearchParams('count='))).toBe('exact')
    expect(readCountMode(new URLSearchParams('count=exact'))).toBe('exact')
    expect(readCountMode(new URLSearchParams('count=none'))).toBe('none')
    try {
      readCountMode(new URLSearchParams('count=estimated'))
      expect.unreachable()
    }
    catch (error) {
      expect((error as MongocampError).status).toBe(400)
      expect((error as MongocampError).code).toBe(4001)
      expect((error as MongocampError).message).toBe('Invalid value for: query parameter count')
    }
  })

  it('leaves out the count headers without a count', () => {
    expect(paginationHeaders(paginationInfo(undefined, 10, 3))).toEqual({ 'x-pagination-rows-per-page': '10', 'x-pagination-current-page': '3' })
    expect(Object.keys(paginationHeaders(paginationInfo(25, 10, 3)))).toHaveLength(4)
  })

  it('a page of an aggregation without a count is $skip and $limit only', () => {
    const match = { $match: { a: 1 } }
    expect(pagedPipeline([match], 0, 10)).toEqual([match, { $limit: 10 }])
    expect(pagedPipeline([match], 20, 10)).toEqual([match, { $skip: 20 }, { $limit: 10 }])
  })
})
