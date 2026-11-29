import { randomBytes } from 'node:crypto'
import type { Document } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ConfigStore } from '../src/config/store'
import { MongocampDatabase } from '../src/database'
import { readPage } from '../src/documents/query'
import { afterFilter, cursorSort, decodeCursor } from '../src/http/cursor'

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const config = new ConfigStore({ env: { CONNECTION_DATABASE: `mongocamp_unit_${randomBytes(4).toString('hex')}` } })
const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
const collection = () => database.db().collection('cursor')
const Total = 1000

function stagesOf(plan: Document | undefined): string[] {
  return plan ? [String(plan.stage), ...stagesOf(plan.inputStage as Document | undefined), ...((plan.inputStages as Document[] | undefined) ?? []).flatMap(stagesOf)] : []
}

/** Every page with `after`, from the first to the one without a next cursor. */
async function walk(request: { filter?: Document, sort?: Document, projection?: Document }, rowsPerPage: number) {
  const find = { filter: request.filter ?? {}, sort: request.sort ?? {}, projection: request.projection ?? {} }
  const documents: Document[] = []
  let after: string | undefined = ''
  let pages = 0
  while (after !== undefined) {
    const page = await readPage(collection(), find, { rowsPerPage, after })
    documents.push(...page.documents)
    after = page.info.next
    pages++
    expect(pages).toBeLessThan(Total)
  }
  return documents
}

const ids = (documents: Document[]) => documents.map(document => Number(document._id.valueOf()))

beforeAll(async () => {
  await database.connect()
  // few distinct values in `group` (ties), `score` with null and missing values, both sorted in both directions
  await database.db().collection<{ _id: number }>('cursor').insertMany(Array.from({ length: Total }, (_, index) => ({
    _id: index,
    group: index % 7,
    ...(index % 10 === 0 ? {} : { score: index % 13 === 0 ? null : (index * 37) % 101 }),
    name: `n${index}`,
  })))
  await collection().createIndex({ group: 1, _id: 1 })
})

afterAll(async () => {
  await database.db().dropDatabase()
  await database.close()
})

describe('cursor paging', () => {
  it('walks the whole collection in _id order, every document once', async () => {
    const documents = await walk({}, 64)
    expect(ids(documents)).toEqual(Array.from({ length: Total }, (_, index) => index))
  })

  for (const sort of [{ group: 1 }, { group: -1 }, { score: 1 }, { score: -1 }, { score: -1, group: 1 }, { group: 1, score: -1, _id: -1 }]) {
    it(`gives the same order as one sorted read: ${JSON.stringify(sort)}`, async () => {
      const keys = cursorSort(sort)
      const expected = await collection().find({}).sort(keys as never).toArray()
      const documents = await walk({ sort }, 33)
      expect(documents).toHaveLength(Total)
      expect(ids(documents)).toEqual(ids(expected))
    })
  }

  it('combines with a filter and a projection that hides the sort field', async () => {
    const filter = { group: { $in: [1, 3] } }
    const documents = await walk({ filter, sort: { score: 1 }, projection: { name: 1 } }, 20)
    const expected = await collection().find(filter).sort(cursorSort({ score: 1 }) as never).toArray()
    expect(ids(documents)).toEqual(ids(expected))
    expect(Object.keys(documents[0]!).sort()).toEqual(['_id', 'name'])
  })

  it('has no next cursor after a page that is not full, and an empty page after a full last one', async () => {
    const last = await readPage(collection(), { filter: { _id: { $gte: 990 } }, sort: {}, projection: {} }, { rowsPerPage: 20, after: '' })
    expect(last.documents).toHaveLength(10)
    expect(last.info.next).toBeUndefined()
    const full = await readPage(collection(), { filter: { _id: { $gte: 990 } }, sort: {}, projection: {} }, { rowsPerPage: 10, after: '' })
    expect(full.info.next).toBeDefined()
    const empty = await readPage(collection(), { filter: { _id: { $gte: 990 } }, sort: {}, projection: {} }, { rowsPerPage: 10, after: full.info.next })
    expect(empty.documents).toEqual([])
    expect(empty.info.next).toBeUndefined()
  })

  it('a deep page reads through the index without a SKIP stage', async () => {
    const sort = cursorSort({ group: 1 })
    let after: string | undefined = ''
    for (let page = 0; page < 10; page++) {
      after = (await readPage(collection(), { filter: {}, sort: { group: 1 }, projection: {} }, { rowsPerPage: 50, after })).info.next
    }
    const explain = await collection().find(afterFilter(sort, decodeCursor(after!, sort))).sort(sort as never).limit(50).explain()
    const stages = stagesOf(explain.queryPlanner.winningPlan)
    expect(stages).toContain('IXSCAN')
    expect(stages).not.toContain('SKIP')
  })
})
