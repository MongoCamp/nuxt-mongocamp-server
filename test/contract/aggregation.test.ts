import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { geodata, isInProcess, loginToken, startExtraServer, target } from './setup/target'

// ported from mongocamp-server `tests/AggregateFilterSuite.scala`, `AggregationTimezoneSuite.scala`, `AggregationGuardSuite.scala`, the
// aggregation and distinct part of `CollectionSuite.scala`, `DatabaseErrorStatusSuite.scala`, and the collection parts of
// `GrantDeniedStatusSuite.scala` and `CorsSuite.scala`

const suffix = randomBytes(3).toString('hex')
let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

type Stage = { stage: string, value: unknown }

const aggregate = (collection: string, pipeline: Stage[], query = '', token = adminToken, baseUrl?: string) =>
  baseUrl
    ? fetch(`${baseUrl}/mongodb/collections/${encodeURIComponent(collection)}/aggregate${query}`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ pipeline, allowDiskUse: false }),
      })
    : call(token, 'POST', `/mongodb/collections/${encodeURIComponent(collection)}/aggregate${query}`, { pipeline, allowDiskUse: false })

describe('aggregation and distinct (CollectionSuite)', () => {
  const geoNear = {
    near: { type: 'Point', coordinates: [-113.4483806208, 44.0010717100] },
    distanceField: 'dist.calculated',
    maxDistance: 200,
    query: { type: 'company' },
    includeLocs: 'dist.location',
    spherical: true,
  }

  it.each(['admin', 'user'])('aggregates with $geoNear as %s', async (who) => {
    const response = await aggregate(geodata('locations'), [{ stage: 'geoNear', value: geoNear }], '', who === 'admin' ? adminToken : userToken) as Awaited<ReturnType<typeof call>>
    expect(response.status).toBe(200)
    expect(response.body).toHaveLength(1)
    expect(response.body[0]).toMatchObject({ name: 'Mollis Dui Associates', type: 'company' })
  })

  it('answers an empty result with an empty list', async () => {
    const noHit = { stage: 'match', value: { name: 'no-such-name' } }
    expect(((await aggregate(geodata('locations'), [noHit])) as Awaited<ReturnType<typeof call>>).body).toEqual([])
    expect(((await aggregate(geodata('locations'), [noHit, { stage: 'count', value: 'total' }])) as Awaited<ReturnType<typeof call>>).body).toEqual([])
  })

  it('answers a database error without the address of the server', async () => {
    const response = await aggregate(geodata('locations'), [{ stage: 'limit', value: 'abc' }]) as Awaited<ReturnType<typeof call>>
    expect(response.status).toBe(400)
    const message = response.headers.get('x-error-message') ?? ''
    expect(message.trim()).not.toBe('')
    expect(message).not.toContain('on server')
    expect(message).not.toContain('The full response is')
  })

  it.each(['admin', 'user'])('gives the distinct values of a field as %s', async (who) => {
    const response = await call(who === 'admin' ? adminToken : userToken, 'POST', '/mongodb/collections/users/distinct/numberrange')
    expect(response.status).toBe(200)
    expect((response.body as number[]).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })
})

describe('the filter of the list as first stage (AggregateFilterSuite)', () => {
  const collection = `aggregateFilter_${suffix}`
  const groupByType: Stage[] = [{ stage: 'group', value: { _id: '$type', n: { $sum: 1 } } }, { stage: 'sort', value: { _id: 1 } }]
  const run = (pipeline: Stage[], filter?: string, rows = 100, name = collection, token = adminToken) =>
    aggregate(name, pipeline, `?rowsPerPage=${rows}&page=1${filter ? `&filter=${encodeURIComponent(filter)}` : ''}`, token) as Promise<Awaited<ReturnType<typeof call>>>

  beforeAll(async () => {
    await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), Array.from({ length: 30 }, (_, index) => ({ name: `doc${index + 1}`, type: index < 10 ? 'a' : index < 20 ? 'b' : 'c', age: index + 1 })))
  })

  it('changes nothing without a filter and filters like a match stage', async () => {
    expect((await run(groupByType)).body.map((entry: Record<string, unknown>) => entry.n)).toEqual([10, 10, 10])
    const viaFilter = await run(groupByType, 'age:[5 TO 15]')
    const viaMatch = await run([{ stage: 'match', value: { age: { $gte: 5, $lte: 15 } } }, ...groupByType])
    expect(viaFilter.body).toEqual(viaMatch.body)
    expect(viaFilter.body.map((entry: Record<string, unknown>) => [entry._id, entry.n])).toEqual([['a', 6], ['b', 5]])
  })

  it('counts the filtered pipeline for the pagination', async () => {
    const response = await run([{ stage: 'sort', value: { age: 1 } }], 'type:b', 4)
    expect(response.headers.get('x-pagination-count-rows')).toBe('10')
    expect(response.headers.get('x-pagination-count-pages')).toBe('3')
    expect(response.body).toHaveLength(4)
    expect((await run(groupByType, 'name:nobody')).body).toEqual([])
    expect((await run(groupByType, 'name:(')).status).toBe(400)
  })

  it('refuses a filter before a stage that has to be first', async () => {
    const geoNear = { stage: 'geoNear', value: { near: { type: 'Point', coordinates: [0, 0] }, distanceField: 'distance', spherical: true } }
    const response = await run([geoNear], 'type:company', 100, geodata('locations'))
    expect([response.status, response.headers.get('x-error-code')]).toEqual([400, '4005'])
    expect((await run([geoNear, { stage: 'limit', value: 1 }], undefined, 100, geodata('locations'))).status).toBe(200)
  })

  it('does not widen what a user may read', async () => {
    expect([401, 403]).toContain((await run(groupByType, 'type:a', 100, 'other', userToken)).status)
  })
})

describe('time zones inside the pipeline (AggregationTimezoneSuite)', () => {
  const collection = `aggregationTimezone_${suffix}`
  const bucketBy = (format: string, timezone: string): Stage[] => [
    { stage: 'group', value: { _id: { $dateToString: { format, date: '$at', timezone } }, n: { $sum: 1 } } },
    { stage: 'sort', value: { _id: 1 } },
  ]
  const buckets = async (pipeline: Stage[]) => {
    const response = await aggregate(collection, pipeline) as Awaited<ReturnType<typeof call>>
    expect(response.status).toBe(200)
    return response.body.map((entry: Record<string, unknown>) => [entry._id, entry.n])
  }

  beforeAll(async () => {
    await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), [
      { name: 'iso', at: '2026-03-29T00:30:00Z' },
      { name: 'wrapper', at: { $date: '2026-03-29T23:30:00Z' } },
      { name: 'iso2', at: '2026-03-29T23:30:00Z' },
    ])
  })

  it('buckets by day and hour in UTC, Europe/Berlin and a fixed offset', async () => {
    expect(await buckets(bucketBy('%Y-%m-%d', 'UTC'))).toEqual([['2026-03-29', 3]])
    expect(await buckets(bucketBy('%Y-%m-%d', 'Europe/Berlin'))).toEqual([['2026-03-29', 1], ['2026-03-30', 2]])
    expect(await buckets(bucketBy('%H', 'Europe/Berlin'))).toEqual([['01', 3]])
    expect(await buckets(bucketBy('%H', 'UTC'))).toEqual([['00', 1], ['23', 2]])
    expect(await buckets(bucketBy('%Y-%m-%d', '+02:00'))).toEqual([['2026-03-29', 1], ['2026-03-30', 2]])
  })

  it('lets $dateTrunc with a time zone pass the guard', async () => {
    const trunc = { $dateTrunc: { date: '$at', unit: 'day', timezone: 'Europe/Berlin' } }
    const response = await aggregate(collection, [{ stage: 'group', value: { _id: trunc, n: { $sum: 1 } } }, { stage: 'sort', value: { _id: 1 } }]) as Awaited<ReturnType<typeof call>>
    expect(response.body.map((entry: Record<string, unknown>) => entry.n)).toEqual([1, 2])
  })
})

describe('the pipeline guard (AggregationGuardSuite)', () => {
  const fn = { $function: { body: 'function(){return 1}', args: [], lang: 'js' } }
  const refused = async (pipeline: Stage[], operator: string) => {
    const response = await aggregate(geodata('locations'), pipeline) as Awaited<ReturnType<typeof call>>
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-code')).toBe('4031')
    expect(response.headers.get('x-error-message')).toContain(operator)
  }

  it('refuses the denied operators anywhere in the pipeline', async () => {
    await refused([{ stage: 'addFields', value: { x: fn } }, { stage: 'limit', value: 1 }], '$function')
    await refused([{ stage: 'match', value: { $where: 'this.a == 1' } }], '$where')
    await refused([{ stage: 'group', value: { _id: '$type', x: { $accumulator: { init: 'f', accumulate: 'f', merge: 'f', lang: 'js' } } } }], '$accumulator')
    await refused([{ stage: 'out', value: 'stolen' }], '$out')
    await refused([{ stage: '$merge', value: { into: 'stolen' } }], '$merge')
    await refused([{ stage: 'lookup', value: { from: 'other', as: 'x', pipeline: [{ $addFields: { y: fn } }] } }], '$function')
    await refused([{ stage: 'facet', value: { a: [{ $match: { $where: 'true' } }] } }], '$where')
    await refused([{ stage: 'collStats', value: { storageStats: {} } }], '$collStats')
    await refused([{ stage: 'indexStats', value: {} }], '$indexStats')
  })

  it('lets a normal pipeline work', async () => {
    expect(((await aggregate(geodata('locations'), [{ stage: 'match', value: { type: { $exists: true } } }, { stage: 'limit', value: 2 }])) as Awaited<ReturnType<typeof call>>).status).toBe(200)
  })

  it.runIf(isInProcess())('takes the denied operators from AGGREGATION_STAGES_DENIED', async () => {
    const server = await startExtraServer({ AGGREGATION_STAGES_DENIED: ['$limit'] })
    try {
      const token = await loginToken(target().admin, server.baseUrl)
      const response = await aggregate(geodata('locations'), [{ stage: 'limit', value: 1 }], '', token, server.baseUrl) as Response
      expect(response.status).toBe(403)
    }
    finally {
      await server.close()
    }
    expect(((await aggregate(geodata('locations'), [{ stage: 'limit', value: 1 }])) as Awaited<ReturnType<typeof call>>).status).toBe(200)
  })

  const as = (token: string, collection: string, ...stages: Stage[]) => aggregate(collection, stages, '', token) as Promise<Awaited<ReturnType<typeof call>>>
  const lookup = (from: unknown) => ({ stage: 'lookup', value: { from, localField: 'a', foreignField: 'b', as: 'x' } })
  const unionWith = (coll: unknown) => ({ stage: 'unionWith', value: coll })
  const graphLookup = (from: string) => ({ stage: 'graphLookup', value: { from, startWith: '$a', connectFromField: 'a', connectToField: 'b', as: 'x' } })
  const collectionRefused = (response: Awaited<ReturnType<typeof call>>) => {
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-message')).toContain('not allowed to read the collection')
  }
  const limit = { stage: 'limit', value: 1 }

  it('needs the read grant for every collection a stage reads', async () => {
    expect((await as(userToken, 'accounts', lookup('users'), limit)).status).toBe(200)
    expect((await as(userToken, 'accounts', unionWith('users'), limit)).status).toBe(200)
    expect((await as(userToken, 'accounts', graphLookup('users'), limit)).status).toBe(200)
    collectionRefused(await as(userToken, 'accounts', lookup('mc_configuration')))
    collectionRefused(await as(userToken, 'accounts', unionWith('mc_configuration')))
    collectionRefused(await as(userToken, 'accounts', unionWith({ coll: 'mc_configuration', pipeline: [] })))
    collectionRefused(await as(userToken, 'accounts', graphLookup('mc_configuration')))
    collectionRefused(await as(userToken, 'accounts', { stage: 'lookup', value: { from: 'users', as: 'x', pipeline: [{ $unionWith: 'mc_configuration' }] } }))
    collectionRefused(await as(userToken, 'accounts', { stage: 'facet', value: { a: [{ $lookup: { from: 'mc_configuration', as: 'x', pipeline: [] } }] } }))
    collectionRefused(await as(userToken, geodata('locations'), lookup('accounts')))
    expect((await as(adminToken, 'accounts', lookup('mc_configuration'), limit)).status).toBe(200)
  })

  it('does not support a lookup into another database', async () => {
    const response = await as(userToken, 'accounts', lookup({ db: 'other', coll: 'users' }))
    expect([response.status, response.headers.get('x-error-code')]).toEqual([403, '4032'])
    expect(response.headers.get('x-error-message')).toContain('not supported')
  })
})

describe('database errors as 4xx (DatabaseErrorStatusSuite)', () => {
  const collection = `errorStatus_${suffix}`
  const noInternalNames = (response: Awaited<ReturnType<typeof call>>) => {
    const text = (response.headers.get('x-error-message') ?? '') + JSON.stringify(response.body)
    expect(text).not.toContain(collection)
    expect(text).not.toContain('same-id-secret')
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    expect(text).not.toContain(`${target().database}.`)
  }

  beforeAll(async () => {
    await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), [{ a: 1, b: 'x' }, { a: 1, b: 'y' }])
  })

  it('answers a duplicate id with 409 without internal names', async () => {
    await call(adminToken, 'PUT', documentsPath(collection), { _id: 'same-id-secret', a: 9 })
    const response = await call(adminToken, 'PUT', documentsPath(collection), { _id: 'same-id-secret', a: 9 })
    expect(response.status).toBe(409)
    noInternalNames(response)
  })

  it('answers an empty field in the projection or sort with 400', async () => {
    for (const query of ['?projection=', '?sort=']) {
      const response = await call(adminToken, 'GET', documentsPath(collection, query))
      expect(response.status, query).toBe(400)
      expect(response.headers.get('x-error-code'), query).toMatch(/^\d+$/)
    }
  })

  it.each([
    ['$bogus', {}],
    ['$unwind', 'a'],
    ['$bucketAuto', { buckets: 2 }],
    ['$limit', 'abc'],
    ['$group', { n: { $sum: 1 } }],
    ['$match', { a: { $bogus: 1 } }],
  ])('answers the pipeline stage %s that the database refuses with 400', async (stage, value) => {
    const response = await aggregate(collection, [{ stage, value }]) as Awaited<ReturnType<typeof call>>
    expect(response.status).toBe(400)
    expect(response.headers.get('x-error-code')).toMatch(/^\d+$/)
    expect(response.headers.get('x-error-message')?.trim()).not.toBe('')
  })
})

describe('denied collection grants (GrantDeniedStatusSuite) and CORS headers on errors (CorsSuite)', () => {
  it('answers a missing collection grant with 403 and code 4011', async () => {
    const response = await call(userToken, 'GET', documentsPath('other'))
    expect([response.status, response.headers.get('x-error-code'), response.headers.get('x-error-message')]).toEqual([403, '4011', 'user not authorized for collection'])
  })

  it.runIf(isInProcess())('answers 403 with AUTH_GRANT_DENIED_STATUS=403, the session stays', async () => {
    const server = await startExtraServer({ AUTH_GRANT_DENIED_STATUS: 403 })
    try {
      const token = await loginToken(target().testUser, server.baseUrl)
      const denied = await fetch(`${server.baseUrl}${documentsPath('other')}`, { headers: { Authorization: `Bearer ${token}` } })
      expect([denied.status, denied.headers.get('x-error-code')]).toEqual([403, '4011'])
      expect((await fetch(`${server.baseUrl}${documentsPath('accounts')}`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200)
      expect((await fetch(`${server.baseUrl}${documentsPath('accounts')}`, { headers: { Authorization: 'Bearer invalid' } })).status).toBe(401)
    }
    finally {
      await server.close()
    }
  })

  it('sends CORS headers with 401, 400 and database errors', async () => {
    // an allowed origin (2.5.0: another origin gets no allow-origin header)
    const origin = { Origin: 'http://localhost:8080' }
    const checks = [
      await fetch(`${target().baseUrl}/mongodb/collections`, { headers: origin }),
      await fetch(`${target().baseUrl}/mongodb/collections`, { headers: { ...origin, Authorization: 'Bearer not.a.token' } }),
      await fetch(`${target().baseUrl}/auth/login`, { method: 'POST', headers: { ...origin, 'content-type': 'application/json' }, body: '{"userId":"admin","password":"wrong"}' }),
      await fetch(`${target().baseUrl}/mongodb/collections/${geodata('locations')}/aggregate`, {
        method: 'POST',
        headers: { ...origin, 'Authorization': `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: '{"pipeline":[{"stage":"limit","value":"abc"}],"allowDiskUse":false}',
      }),
      await fetch(`${target().baseUrl}${documentsPath('accounts', '/search')}`, {
        method: 'POST',
        headers: { ...origin, 'Authorization': `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: '{"filter":"name:("}',
      }),
    ]
    expect(checks.map(response => response.status)).toEqual([401, 401, 401, 400, 400])
    for (const response of checks) {
      expect(response.headers.get('access-control-allow-origin')).toBeTruthy()
      expect(response.headers.get('access-control-allow-headers')).toBeTruthy()
    }
  })
})
