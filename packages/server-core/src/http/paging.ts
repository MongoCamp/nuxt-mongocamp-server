import { MongocampError } from './errors'

/** Pagination of list routes (`PagingFunctions.scala`, `MongoPaginatedFilter.scala`): 1-based pages, 100 rows per page by default. */

export const DefaultRowsPerPage = 100

export const PaginationHeaders = {
  rowsPerPage: 'x-pagination-rows-per-page',
  currentPage: 'x-pagination-current-page',
  countRows: 'x-pagination-count-rows',
  countPages: 'x-pagination-count-pages',
} as const

export interface Paging {
  rowsPerPage?: number
  page?: number
}

/** Query parameter `count`: `exact` (default) counts the matching documents, `none` skips the count and its headers. */
export type CountMode = 'exact' | 'none'

export const CountModes: readonly CountMode[] = ['exact', 'none']

/** `allCount` and `pagesCount` are missing when the count was skipped (`count=none`). */
export interface PaginationInfo {
  allCount?: number
  perPage: number
  page: number
  pagesCount?: number
}

function longQuery(params: URLSearchParams, name: string): number | undefined {
  const raw = params.get(name)
  if (raw === null || raw === '') {
    return undefined
  }
  const value = /^[+-]?\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN
  if (!Number.isSafeInteger(value)) {
    throw MongocampError.decodeFailure(`query parameter ${name}`)
  }
  return value
}

/** Reads `rowsPerPage` and `page` from the query; a value that is not a whole number is a decode failure (400, code 4001). */
export function readPaging(params: URLSearchParams): Paging {
  return { rowsPerPage: longQuery(params, 'rowsPerPage'), page: longQuery(params, 'page') }
}

/** Reads `count` from the query; anything but `exact` or `none` is a decode failure (400, code 4001). */
export function readCountMode(params: URLSearchParams): CountMode {
  const raw = params.get('count')
  if (raw === null || raw === '') {
    return 'exact'
  }
  if (!(CountModes as readonly string[]).includes(raw)) {
    throw MongocampError.decodeFailure('query parameter count')
  }
  return raw as CountMode
}

/** Rows per page and page with their defaults; values that are not positive are a bad request. */
export function resolvePaging(paging: Paging): { rows: number, page: number, skip: number } {
  const rows = paging.rowsPerPage ?? DefaultRowsPerPage
  const page = paging.page ?? 1
  if (rows <= 0) {
    throw MongocampError.badRequest('rows per page must be greater then 0.')
  }
  if (page <= 0) {
    throw MongocampError.badRequest('page must be greater then 0.')
  }
  return { rows, page, skip: (page - 1) * rows }
}

export function paginationInfo(count: number | undefined, rows: number, page: number): PaginationInfo {
  return count === undefined ? { perPage: rows, page } : { allCount: count, perPage: rows, page, pagesCount: Math.ceil(count / rows) }
}

/** Pagination of a list that is already in memory (`PaginationResult.listToPaginationResult`). */
export function paginateList<T>(list: T[], paging: Paging): { items: T[], info: PaginationInfo } {
  const rows = paging.rowsPerPage ?? DefaultRowsPerPage
  const page = paging.page ?? 1
  return {
    items: list.slice((page - 1) * rows, page * rows),
    info: paginationInfo(list.length, rows, page),
  }
}

export function paginationHeaders(info: PaginationInfo): Record<string, string> {
  return {
    ...(info.allCount === undefined ? {} : { [PaginationHeaders.countRows]: String(info.allCount) }),
    [PaginationHeaders.rowsPerPage]: String(info.perPage),
    [PaginationHeaders.currentPage]: String(info.page),
    ...(info.pagesCount === undefined ? {} : { [PaginationHeaders.countPages]: String(info.pagesCount) }),
  }
}
