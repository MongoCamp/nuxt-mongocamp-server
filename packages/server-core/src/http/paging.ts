import { MongocampError } from './errors'

/** Pagination of list routes (`PagingFunctions.scala`, `MongoPaginatedFilter.scala`): 1-based pages, 100 rows per page by default. */

export const DefaultRowsPerPage = 100

export const PaginationHeaders = {
  rowsPerPage: 'x-pagination-rows-per-page',
  currentPage: 'x-pagination-current-page',
  countRows: 'x-pagination-count-rows',
  countPages: 'x-pagination-count-pages',
  next: 'x-pagination-next',
} as const

/** `after` switches to cursor paging (`http/cursor.ts`): the token of the previous page, or empty for the first page. */
export interface Paging {
  rowsPerPage?: number | undefined
  page?: number | undefined
  after?: string | undefined
}

/** Query parameter `count`: `exact` (default) counts the matching documents, `none` skips the count and its headers. */
export type CountMode = 'exact' | 'none'

export const CountModes: readonly CountMode[] = ['exact', 'none']

/**
 * `allCount` and `pagesCount` are missing when the count was skipped (`count=none`), `page` with cursor paging; `next` is the cursor of the
 * next page, missing when the page is the last one.
 */
export interface PaginationInfo {
  allCount?: number
  perPage: number
  page?: number
  pagesCount?: number
  next?: string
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

/**
 * Reads `rowsPerPage`, `page` and `after` from the query; a value that is not a whole number is a decode failure (400, code 4001), `page`
 * together with `after` a bad request.
 */
/** `PAGING_MAX_ROWS` (2.5.0, 0: no limit): a larger `rowsPerPage` reads that many; document reads and, since 2.6.0, file lists. */
export function limitPaging(paging: Paging, maxRows: number): Paging {
  return maxRows > 0 && (paging.rowsPerPage ?? 0) > maxRows ? { ...paging, rowsPerPage: maxRows } : paging
}

export function readPaging(params: URLSearchParams): Paging {
  const paging: Paging = { rowsPerPage: longQuery(params, 'rowsPerPage'), page: longQuery(params, 'page') }
  if (params.has('after')) {
    if (paging.page !== undefined) {
      throw MongocampError.badRequest('page and after cannot be combined.')
    }
    paging.after = params.get('after') ?? ''
  }
  return paging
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

export function paginationInfo(count: number | undefined, rows: number, page: number | undefined, next?: string): PaginationInfo {
  return {
    ...(count === undefined ? {} : { allCount: count }),
    perPage: rows,
    ...(page === undefined ? {} : { page }),
    ...(count === undefined ? {} : { pagesCount: Math.ceil(count / rows) }),
    ...(next === undefined ? {} : { next }),
  }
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
    ...(info.page === undefined ? {} : { [PaginationHeaders.currentPage]: String(info.page) }),
    ...(info.pagesCount === undefined ? {} : { [PaginationHeaders.countPages]: String(info.pagesCount) }),
    ...(info.next === undefined ? {} : { [PaginationHeaders.next]: info.next }),
  }
}
