import type { ClientSession, Collection } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { readPage } from '../src/documents/query'
import { isSessionBound, withSession } from '../src/documents/session'

// 3.0.0: in a transaction the first commands must not run in parallel (each would start the transaction with the same number, "start a
// new transaction at the active transaction number"); readPage counts and reads one after the other there, in parallel otherwise

function fakeCollection(log: string[]): Collection {
  const delay = () => new Promise(resolve => setTimeout(resolve, 10))
  const cursor = {
    sort: () => cursor,
    project: () => cursor,
    skip: () => cursor,
    limit: () => cursor,
    toArray: async () => {
      log.push('find:start')
      await delay()
      log.push('find:end')
      return [{ a: 1 }]
    },
  }
  return {
    find: () => cursor,
    countDocuments: async () => {
      log.push('count:start')
      await delay()
      log.push('count:end')
      return 1
    },
    estimatedDocumentCount: async () => {
      log.push('estimated')
      return 1
    },
  } as unknown as Collection
}

const session = {} as ClientSession

describe('readPage in a session', () => {
  it('marks the collections of withSession', () => {
    expect(isSessionBound(fakeCollection([]))).toBe(false)
    expect(isSessionBound(withSession(fakeCollection([]), session))).toBe(true)
  })

  it('counts and reads in parallel without a session', async () => {
    const log: string[] = []
    await readPage(fakeCollection(log), { filter: { a: 1 }, sort: {}, projection: {} }, { rowsPerPage: 10, page: 1 })
    expect(log.indexOf('find:start')).toBeLessThan(log.indexOf('count:end'))
  })

  it('counts first, then reads, in a session; no estimatedDocumentCount there', async () => {
    const log: string[] = []
    const page = await readPage(withSession(fakeCollection(log), session), { filter: {}, sort: {}, projection: {} }, { rowsPerPage: 10, page: 1 })
    expect(log).toEqual(['count:start', 'count:end', 'find:start', 'find:end'])
    expect(page.info.allCount).toBe(1)
  })
})
