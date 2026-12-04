import { randomBytes } from 'node:crypto'
import { Long, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { call, documentsPath } from './setup/http'
import { bearer, isInProcess, loginToken, request, startExtraServer, withDatabase } from './setup/target'

// 2.1.0: the caveats of nuxt-ui-mongocamp (brain/project/mongocamp-server-2-0-behavior.md) that this server fixes

const suffix = randomBytes(3).toString('hex')
let adminToken: string

beforeAll(async () => {
  adminToken = await loginToken()
})

describe('users and grants', () => {
  it('names the user in the 404 of a delete', async () => {
    const response = await call(adminToken, 'DELETE', `/admin/users/nobody_${suffix}`)
    expect([response.status, response.headers.get('x-error-message')]).toEqual([404, `user nobody_${suffix} does not exist`])
  })

  it('never answers the password hash of mc_users in the document routes', async () => {
    const users = 'mc_users'
    const list = await call(adminToken, 'GET', documentsPath(users))
    expect(list.status).toBe(200)
    expect(list.body.length).toBeGreaterThan(0)
    expect(list.body.every((user: Record<string, unknown>) => !('password' in user) && 'userId' in user)).toBe(true)
    const search = await call(adminToken, 'POST', documentsPath(users, '/search'), { filter: '' })
    expect(search.body.some((user: Record<string, unknown>) => 'password' in user)).toBe(false)
    const one = list.body[0] as { _id: { $oid: string } | string }
    const id = typeof one._id === 'string' ? one._id : one._id.$oid
    expect('password' in (await call(adminToken, 'GET', documentsPath(users, `/${id}`))).body).toBe(false)
    const exported = await call(adminToken, 'GET', documentsPath(users, '/export?format=ndjson'))
    expect(String(exported.body)).not.toContain('"password"')
    const csv = await call(adminToken, 'GET', documentsPath(users, '/export?format=csv'))
    expect(String(csv.body).split('\r\n')[0]).not.toContain('password')
    // a pipeline cannot copy the hash under another name
    const aggregated = await call(adminToken, 'POST', `/mongodb/collections/${users}/aggregate`, { pipeline: [{ stage: 'project', value: { hash: '$password' } }], allowDiskUse: false })
    expect(aggregated.status).toBe(200)
    expect(aggregated.body.every((row: Record<string, unknown>) => row.hash === undefined)).toBe(true)
    expect((await call(adminToken, 'POST', `/mongodb/collections/${users}/distinct/password`)).status).toBe(400)
    expect((await call(adminToken, 'POST', documentsPath(users), { filter: {}, sort: {}, projection: { hash: '$password' } })).status).toBe(400)
    // other collections are not touched
    const other = `secrets_${suffix}`
    await call(adminToken, 'PUT', documentsPath(other), { password: 'visible' })
    expect((await call(adminToken, 'GET', documentsPath(other))).body[0].password).toBe('visible')
    await call(adminToken, 'DELETE', `/mongodb/collections/${other}`)
  })
})

describe.runIf(isInProcess())('api keys in mc_users reads (USERS_READ_HIDE_API_KEY, 2.6.0; default true in 3.0.0)', () => {
  it('leaves apiKey out by default, answers it with USERS_READ_HIDE_API_KEY=false, the admin routes keep it', async () => {
    const userId = `apikey_user_${suffix}`
    expect((await call(adminToken, 'PUT', '/admin/users', { userId, password: 'apikey-password', roles: [] })).status).toBe(200)
    const generated = await call(adminToken, 'PATCH', `/admin/users/${userId}/apikey`)
    expect(typeof generated.body.value).toBe('string')
    const filter = encodeURIComponent(`userId:${userId}`)
    try {
      expect((await call(adminToken, 'GET', documentsPath('mc_users', `?filter=${filter}`))).body[0]).not.toHaveProperty('apiKey')
      // the way back to 2.x
      const legacy = await startExtraServer({ USERS_READ_HIDE_API_KEY: false })
      try {
        const token = await loginToken(undefined, legacy.baseUrl)
        const listed = await (await request(documentsPath('mc_users', `?filter=${filter}`), { headers: bearer(token) }, legacy.baseUrl)).json() as Array<Record<string, unknown>>
        expect(listed[0]).toHaveProperty('apiKey')
      }
      finally {
        await legacy.close()
      }
      const server = await startExtraServer({ USERS_READ_HIDE_API_KEY: true })
      try {
        const token = await loginToken(undefined, server.baseUrl)
        const read = async (path: string, init: RequestInit = {}) => (await request(documentsPath('mc_users', path), { ...init, headers: { ...bearer(token), 'content-type': 'application/json' } }, server.baseUrl)).text()
        for (const text of [
          await read(`?filter=${filter}`),
          await read('/search', { method: 'POST', body: JSON.stringify({ filter: `userId:${userId}` }) }),
          await read(`/export?format=ndjson&filter=${filter}`),
        ]) {
          expect(text).toContain(userId)
          expect(text).not.toContain('apiKey')
          expect(text).not.toContain('password')
        }
        const aggregated = await request(`/mongodb/collections/mc_users/aggregate`, { method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, body: JSON.stringify({ pipeline: [{ stage: 'project', value: { key: '$apiKey' } }], allowDiskUse: false }) }, server.baseUrl)
        expect(aggregated.status).toBe(200)
        expect(((await aggregated.json()) as Array<Record<string, unknown>>).every(row => row.key === undefined)).toBe(true)
        const admin = await (await request(`/admin/users/${userId}`, { headers: bearer(token) }, server.baseUrl)).json() as Record<string, unknown>
        expect(admin.apiKey).toBe(generated.body.value)
      }
      finally {
        await server.close()
      }
    }
    finally {
      await call(adminToken, 'DELETE', `/admin/users/${userId}`)
    }
  })
})

describe('long filters in the body', () => {
  const collection = `bodyfilter_${suffix}`
  const longFilter = `n:(${Array.from({ length: 900 }, (_, index) => index + 10).join(' OR ')} OR 1 OR 2)`

  beforeAll(async () => {
    await call(adminToken, 'PUT', documentsPath(collection, '/many/insert'), [{ n: 1 }, { n: 2 }, { n: 3 }])
  })

  afterAll(async () => {
    await call(adminToken, 'DELETE', `/mongodb/collections/${collection}`)
  })

  it('counts with POST …/documents/count', async () => {
    expect(longFilter.length).toBeGreaterThan(4000)
    const response = await call(adminToken, 'POST', documentsPath(collection, '/count'), { filter: longFilter })
    expect([response.status, response.body]).toEqual([200, { count: 2 }])
    expect((await call(adminToken, 'POST', documentsPath(collection, '/count'), {})).body).toEqual({ count: 3 })
  })

  it('exports with POST …/documents/export', async () => {
    const response = await call(adminToken, 'POST', documentsPath(collection, '/export?format=json&extendedJson=plain'), { filter: longFilter, sort: ['-n'], projection: ['n'], limit: 5 })
    expect(response.status).toBe(200)
    expect((response.body as Array<{ n: number }>).map(document => document.n)).toEqual([2, 1])
    expect((await call(adminToken, 'POST', documentsPath(collection, '/export'), { filter: 'n:(' })).status).toBe(400)
  })

  it('aggregates with the filter in the body, one of query and body', async () => {
    const pipeline = [{ stage: 'group', value: { _id: null, sum: { $sum: '$n' } } }]
    const response = await call(adminToken, 'POST', `/mongodb/collections/${collection}/aggregate?extendedJson=plain`, { pipeline, allowDiskUse: false, filter: longFilter })
    expect([response.status, response.body[0]?.sum]).toEqual([200, 3])
    const both = await call(adminToken, 'POST', `/mongodb/collections/${collection}/aggregate?filter=n:1`, { pipeline, allowDiskUse: false, filter: 'n:2' })
    expect([both.status, both.headers.get('x-error-code')]).toEqual([400, '4004'])
  })

  it('ends the export with a marker on trailer=true', async () => {
    const ndjson = await call(adminToken, 'GET', documentsPath(collection, '/export?format=ndjson&trailer=true'))
    const lines = String(ndjson.body).trim().split('\n')
    expect(JSON.parse(lines.at(-1)!)).toEqual({ $end: true, count: 3 })
    expect(lines).toHaveLength(4)
    const csv = await call(adminToken, 'POST', documentsPath(collection, '/export?format=csv&trailer=true'), { projection: ['n'] })
    expect(String(csv.body).trim().split('\r\n').at(-1)).toBe('# end 3')
    // without trailer nothing changes
    expect(String((await call(adminToken, 'GET', documentsPath(collection, '/export?format=ndjson'))).body).trim().split('\n')).toHaveLength(3)
  })
})

describe.runIf(isInProcess())('typed values', () => {
  const collection = `typed_${suffix}`
  const oid = new ObjectId('6ad7e738a1b2c3d4e5f60718')

  beforeAll(async () => {
    await withDatabase(db => db.collection(collection).insertMany([
      { _id: oid, big: Long.fromString('9007199254740993'), note: '2024-06-15T12:00:00Z', at: new Date('2024-06-15T12:00:00Z') },
      { _id: new ObjectId('5bc0000000000000000000aa'), big: Long.fromNumber(1), note: 'other', at: new Date('2024-06-16T00:00:00Z') },
    ]))
  })

  afterAll(async () => {
    await withDatabase(db => db.collection(collection).drop())
  })

  const ids = async (filter: string) => (await call(adminToken, 'GET', documentsPath(collection, `?extendedJson=plain&filter=${encodeURIComponent(filter)}`))).body.map((document: { _id: string }) => document._id)

  it('keeps big integers in distinct with extendedJson', async () => {
    const plain = await fetchText(`/mongodb/collections/${collection}/distinct/big`)
    expect(plain).toContain('9007199254740993')
    const typed = await call(adminToken, 'POST', `/mongodb/collections/${collection}/distinct/big?extendedJson=relaxed`)
    expect(typed.body).toEqual(expect.arrayContaining([{ $numberLong: '9007199254740993' }, 1]))
  })

  it('finds a text that looks like a date with a quoted value', async () => {
    expect(await ids('note:"2024-06-15T12:00:00Z"')).toEqual([oid.toHexString()])
    expect(await ids('at:"2024-06-15T12:00:00Z"')).toEqual([oid.toHexString()])
  })

  it('covers the whole day of an inclusive bare date as upper bound', async () => {
    expect(await ids('at:[* TO 2024-06-15]')).toEqual([oid.toHexString()])
    expect(await ids('at:{* TO 2024-06-15}')).toEqual([])
  })

  it('matches ObjectIds with a wildcard on _id', async () => {
    expect(await ids('_id:6ad7e7*')).toEqual([oid.toHexString()])
    expect(await ids('_id:*f60718')).toEqual([oid.toHexString()])
    expect(await ids('_id:6AD7E7*')).toEqual([oid.toHexString()])
    expect(await ids('-_id:6ad7e7*')).toEqual(['5bc0000000000000000000aa'])
  })
})

/** The raw text of an answer: parsing JSON would round integers beyond 2^53. */
async function fetchText(path: string): Promise<string> {
  return (await request(path, { method: 'POST', headers: bearer(adminToken) })).text()
}
