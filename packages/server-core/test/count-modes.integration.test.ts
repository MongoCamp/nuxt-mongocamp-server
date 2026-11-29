import { randomBytes } from 'node:crypto'
import type { Document } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ConfigStore } from '../src/config/store'
import { MongocampDatabase } from '../src/database'
import { pagedPipeline, paginatedAggregation, paginatedFind } from '../src/documents/query'

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const config = new ConfigStore({ env: { CONNECTION_DATABASE: `mongocamp_unit_${randomBytes(4).toString('hex')}` } })
const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
const collection = () => database.db().collection('counted')

/** All stage names of an aggregation explain (`$cursor` / `queryPlanner` stages and the pipeline stages after them). */
function stageNames(explain: Document): string[] {
  const stages = Array.isArray(explain.stages) ? explain.stages as Document[] : []
  return stages.flatMap(stage => Object.keys(stage))
}

beforeAll(async () => {
  await database.connect()
  await collection().insertMany(Array.from({ length: 25 }, (_, index) => ({ n: index, group: index % 2 === 0 ? 'even' : 'odd' })))
})

afterAll(async () => {
  await database.db().dropDatabase()
  await database.close()
})

describe('count modes', () => {
  const request = (filter: Document = {}) => ({ filter, sort: { n: 1 }, projection: {} })

  it('exact counts with and without a filter', async () => {
    expect((await paginatedFind(collection(), request(), { rowsPerPage: 10 })).info).toEqual({ allCount: 25, perPage: 10, page: 1, pagesCount: 3 })
    expect((await paginatedFind(collection(), request({ group: 'odd' }), { rowsPerPage: 10 })).info.allCount).toBe(12)
  })

  it('none reads the page without a count', async () => {
    const page = await paginatedFind(collection(), request({ group: 'odd' }), { rowsPerPage: 5, page: 2 }, undefined, 'none')
    expect(page.items.map(item => item.n)).toEqual([11, 13, 15, 17, 19])
    expect(page.info).toEqual({ perPage: 5, page: 2 })
  })

  it('an aggregation without a count has no $facet and gives the same page', async () => {
    const pipeline = [{ $match: { group: 'even' } }, { $sort: { n: 1 } }]
    const counted = await paginatedAggregation(collection(), pipeline, false, { rowsPerPage: 4, page: 2 })
    const uncounted = await paginatedAggregation(collection(), pipeline, false, { rowsPerPage: 4, page: 2 }, 'none')
    expect(uncounted.documents.map(document => Number(document.n.valueOf()))).toEqual([8, 10, 12, 14])
    expect(uncounted.documents).toEqual(counted.documents)
    expect(counted.info.allCount).toBe(13)
    expect(uncounted.info).toEqual({ perPage: 4, page: 2 })
    const explain = await collection().aggregate(pagedPipeline(pipeline, 4, 4)).explain()
    expect(JSON.stringify(explain)).not.toContain('$facet')
    expect(stageNames(explain)).not.toContain('$count')
  })
})
