import { describe, expect, it } from 'vitest'
import { AuthorizedUser } from '../src/auth/model'
import type { MongocampContext } from '../src/context'
import { DocumentService } from '../src/documents/service'
import { WriteInterceptors } from '../src/events/interceptors'
import { MongocampError } from '../src/http/errors'

// 2.4.0 (plan 05 phase 3): the document service checks grants and scopes reads without HTTP

const grant = (name: string, read: boolean, write: boolean, administrate: boolean) => ({ name, read, write, administrate, grantType: 'COLLECTION' })
const reader = new AuthorizedUser({ userId: 'reader', password: '', apiKey: null, roles: ['r'] }, [{ name: 'r', isAdmin: false, collectionGrants: [grant('orders', true, false, false)] }])

/** A context without database: the operations must refuse before they read. */
function service(): { documents: DocumentService, reads: string[] } {
  const reads: string[] = []
  const collection = new Proxy({}, { get: (_target, name) => () => {
    reads.push(String(name))
    return { toArray: async () => [] }
  } })
  const context = {
    auth: { requireRight: (user: AuthorizedUser, name: string, right: 'read' | 'write' | 'administrate') => {
      const allowed = right === 'read' ? user.canRead(name) : right === 'write' ? user.canWrite(name) : user.canAdministrate(name)
      if (!allowed) {
        throw MongocampError.forbidden('user not authorized for collection')
      }
    } },
    database: { db: () => ({ databaseName: 'main', collection: () => collection }) },
    interceptors: new WriteInterceptors(),
    config: { list: () => ['$where', '$function', '$accumulator'] },
  } as unknown as MongocampContext
  return { documents: new DocumentService(context), reads }
}

describe('document service', () => {
  it('refuses a collection without the read grant before it reads', async () => {
    const { documents, reads } = service()
    await expect(documents.count(reader, 'invoices', {})).rejects.toMatchObject({ status: 403, message: 'user not authorized for collection' })
    await expect(documents.get(reader, 'invoices', 'x')).rejects.toMatchObject({ status: 403 })
    expect(reads).toEqual([])
  })

  it('refuses withDeleted without the administrate grant', async () => {
    const { documents, reads } = service()
    await expect(documents.count(reader, 'orders', {}, { withDeleted: true })).rejects.toMatchObject({ status: 403, message: 'withDeleted needs the administrate grant of the collection' })
    expect(reads).toEqual([])
  })

  it('reads with the scope of the hooks', async () => {
    const { documents } = service()
    const seen: unknown[] = []
    // a stand-in for the database: count with the filter it gets
    ;(documents as unknown as { collection: () => unknown }).collection = () => ({
      countDocuments: async (filter: unknown) => {
        seen.push(filter)
        return 1
      },
    })
    const context = (documents as unknown as { context: MongocampContext }).context
    context.interceptors.on('document:beforeRead', (event) => {
      event.scopes.push({ tenant: 't1' })
    })
    expect(await documents.count(reader, 'orders', { status: 'open' })).toBe(1)
    expect(seen).toEqual([{ $and: [{ status: 'open' }, { tenant: 't1' }] }])
  })

  it('expands with one query per reference, ids deduplicated, order kept', async () => {
    const { documents } = service()
    const queries: unknown[] = []
    const targets = [{ _id: 'c1', name: 'one' }, { _id: 'c2', name: 'two' }]
    ;(documents as unknown as { collection: () => unknown }).collection = () => ({
      find: (filter: { _id: { $in: string[] } }) => {
        queries.push(filter)
        return { toArray: async () => targets.filter(target => filter._id.$in.includes(target._id)) }
      },
    })
    ;(documents as unknown as { context: { database: unknown } }).context.database = { db: () => ({ databaseName: 'main' }), internalCollectionName: (name: string) => `mc_${name}` }
    const refs = [{ field: 'customerId', collection: 'orders', many: false }, { field: 'tagIds', collection: 'orders', many: true }]
    const result = await documents.expand(reader, [
      { _id: 1, customerId: 'c1', tagIds: ['c2', 'x', 'c1'] },
      { _id: 2, customerId: 'c1' },
      { _id: 3, customerId: 'x' },
    ], refs)
    expect(queries).toEqual([{ _id: { $in: ['c1', 'x'] } }, { _id: { $in: ['c2', 'x', 'c1'] } }])
    expect(result).toEqual([
      { _id: 1, customerId: targets[0], tagIds: [targets[1], targets[0]] },
      { _id: 2, customerId: targets[0] },
      { _id: 3, customerId: null },
    ])
  })
})
