import { beforeEach, describe, expect, it, vi } from 'vitest'

const documentApi = { listDocuments: vi.fn() }

vi.mock('#app', () => ({
  useRuntimeConfig: () => ({ public: { mongocamp: { paginationSize: 20 } } }),
}))

vi.mock('../src/runtime/composables/mongocampApi', () => ({
  useMongocampApi: () => ({ documentApi }),
}))

const { useMongocampSearch, usePaginatedFind } = await import('../src/runtime/composables/mongocampSearch')

describe('search composables', () => {
  beforeEach(() => {
    documentApi.listDocuments.mockReset()
    documentApi.listDocuments.mockResolvedValue([])
  })

  it('leaves the case mode to the server by default', async () => {
    await useMongocampSearch().find('users', 'name:abc*')
    expect(documentApi.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ collectionName: 'users', filter: 'name:abc*', rowsPerPage: 20, filterCaseInsensitive: undefined }))
  })

  it('passes filterCaseInsensitive to the list (server 2.0.0 matches wildcards case-sensitively)', async () => {
    await useMongocampSearch().find('users', 'name:abc*', 2, undefined, undefined, 10, true)
    expect(documentApi.listDocuments).toHaveBeenCalledWith(expect.objectContaining({ page: 2, rowsPerPage: 10, filterCaseInsensitive: true }))
    await usePaginatedFind('users', { filter: 'name:abc*', filterCaseInsensitive: true }).load()
    expect(documentApi.listDocuments).toHaveBeenLastCalledWith(expect.objectContaining({ filter: 'name:abc*', filterCaseInsensitive: true }))
  })
})
