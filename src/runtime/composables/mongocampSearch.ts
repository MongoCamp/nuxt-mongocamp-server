import type { Ref } from 'vue'
import { ref } from 'vue'
import type { FindRequest, MongoFindRequest } from '../api'
import type { FilterFieldValue } from '../utils/buildFieldFilterExpression'
import { buildFieldFilterExpression } from '../utils/buildFieldFilterExpression'

import { useMongocampApi } from './mongocampApi'
import { useRuntimeConfig } from '#app'

export function useMongocampSearch() {
  const { documentApi } = useMongocampApi()

  const config = useRuntimeConfig()

  const mongoFindRequest = (filter: object = {}, sort: object = {}, projection: object = {}) => {
    return <MongoFindRequest>{ filter, sort, projection }
  }

  const findRequest = (collection: string, searchParameter: MongoFindRequest = mongoFindRequest(), rows: number = config.public.mongocamp?.paginationSize, actualPage = 1) => {
    return <FindRequest>{ collectionName: collection, mongoFindRequest: searchParameter, rowsPerPage: rows, page: actualPage } as FindRequest
  }

  /** `filterCaseInsensitive`: wildcards of the filter ignore the case (server 2.0.0 matches them case-sensitively by default). */
  function find(collectionName: string, filter: string | undefined, page = 1, sort: string[] | undefined = undefined, projection: string[] | undefined = undefined, rowsPerPage: number = config.public.mongocamp?.paginationSize, filterCaseInsensitive?: boolean) {
    return documentApi.listDocuments({ collectionName, filter, sort, projection, page, rowsPerPage, filterCaseInsensitive })
  }

  function findAll(collectionName: string, page = 1, sort: string[] | undefined = undefined, projection: string[] | undefined = undefined, rowsPerPage: number = config.public.mongocamp?.paginationSize) {
    return find(collectionName, undefined, page, sort, projection, rowsPerPage)
  }

  function findByField(collectionName: string, field: string, value: FilterFieldValue, page = 1, sort: string[] | undefined = undefined, projection: string[] | undefined = undefined, rowsPerPage: number = config.public.mongocamp?.paginationSize) {
    const expression = buildFieldFilterExpression(field, value)
    return find(collectionName, expression, page, sort, projection, rowsPerPage)
  }

  return { mongoFindRequest, findRequest, find, findAll, findByField }
}

export interface PaginatedFindOptions {
  filter?: string
  sort?: string[]
  projection?: string[]
  rowsPerPage?: number
  /** Wildcards of the filter ignore the case (server 2.0.0 matches them case-sensitively by default). */
  filterCaseInsensitive?: boolean
}

/**
 * The pages of a find; `T` types the documents as the server sends them (default as before). Typed and decoded documents:
 * `useMongocampCollection(name).paginated()` (2.3.0).
 */
export function usePaginatedFind<T = { [key: string]: string }>(collectionName: string, options: PaginatedFindOptions = {}) {
  const { find } = useMongocampSearch()
  const config = useRuntimeConfig()

  const page = ref(1)
  const rowsPerPage = ref(options.rowsPerPage ?? config.public.mongocamp?.paginationSize)
  const documents = ref<T[]>([]) as Ref<T[]>
  const pending = ref(false)
  const error = ref<unknown>(null)

  async function load() {
    pending.value = true
    error.value = null
    try {
      documents.value = await find(collectionName, options.filter, page.value, options.sort, options.projection, rowsPerPage.value, options.filterCaseInsensitive) as T[]
    }
    catch (e) {
      error.value = e
    }
    finally {
      pending.value = false
    }
  }

  function goToPage(target: number) {
    page.value = Math.max(1, target)
    return load()
  }

  function nextPage() {
    return goToPage(page.value + 1)
  }

  function previousPage() {
    return goToPage(page.value - 1)
  }

  return { documents, page, rowsPerPage, pending, error, load, nextPage, previousPage, goToPage }
}
