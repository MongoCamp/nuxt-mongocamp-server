import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { UserInformation } from '../src/auth/model'
import { hashToken, TokenCache } from '../src/auth/token-cache'
import { ConfigStore } from '../src/config/store'
import { MongocampDatabase } from '../src/database'

// ported from mongocamp-server `tests/TokenCacheSuite.scala`, with a clock of its own instead of sleeping

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const config = new ConfigStore({ env: { CONNECTION_DATABASE: `mongocamp_unit_${randomBytes(4).toString('hex')}` } })
const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
const user: UserInformation = { userId: 'admin', password: 'x', apiKey: null, roles: ['adminRole'] }

let clock = Date.now()
const now = () => clock

function newCache(): TokenCache {
  return new TokenCache(database, config, async userId => (userId === user.userId ? user : undefined), now)
}

async function newToken(cache: TokenCache): Promise<string> {
  const token = `token-${randomBytes(8).toString('hex')}`
  await cache.saveToken(token, user)
  return token
}

beforeAll(async () => {
  await database.connect()
  await newCache().createIndexes()
})

afterAll(async () => {
  await database.db().dropDatabase()
  await database.close()
})

describe('token cache', () => {
  it('a superseded token is valid inside the grace period and invalid after it', async () => {
    const cache = newCache()
    const token = await newToken(cache)
    expect(await cache.validateToken(token)).toBeDefined()
    await cache.supersede(token, 1000)
    expect(await cache.validateToken(token)).toBeDefined()
    clock += 1300
    expect(await cache.validateToken(token)).toBeUndefined()
  })

  it('superseding one token does not touch the others', async () => {
    const cache = newCache()
    const old = await newToken(cache)
    const other = await newToken(cache)
    await cache.supersede(old, 0)
    expect(await cache.validateToken(old)).toBeUndefined()
    expect(await cache.validateToken(other)).toBeDefined()
  })

  it('superseding shortens the entry in the database', async () => {
    const cache = newCache()
    const token = await newToken(cache)
    await cache.supersede(token, 30_000)
    const entry = await cache.collection.findOne({ token: hashToken(token) })
    expect((entry?.validTo as Date).getTime()).toBeLessThanOrEqual(clock + 30_000)
  })

  it('a token that is superseded twice keeps the earlier end', async () => {
    const cache = newCache()
    const token = await newToken(cache)
    await cache.supersede(token, 0)
    await cache.supersede(token, 3_600_000)
    expect(await cache.validateToken(token)).toBeUndefined()
  })

  it('stores the hash of a token, not the token', async () => {
    const cache = newCache()
    const token = await newToken(cache)
    expect(await cache.collection.findOne({ token })).toBeNull()
    expect((await cache.collection.findOne({ token: hashToken(token) }))?.userId).toBe('admin')
  })

  it('another instance validates a token through the database, an expired entry is removed', async () => {
    const token = await newToken(newCache())
    expect((await newCache().validateToken(token))?.userId).toBe('admin')
    clock += 7 * 3_600_000
    expect(await newCache().validateToken(token)).toBeUndefined()
    expect(await newCache().collection.findOne({ token: hashToken(token) })).toBeNull()
  })

  it('revokes the tokens of a user except the one to keep', async () => {
    const cache = newCache()
    const keep = await newToken(cache)
    const other = await newToken(cache)
    await cache.invalidateUserTokens('admin', keep)
    expect(await cache.validateToken(keep)).toBeDefined()
    expect(await cache.validateToken(other)).toBeUndefined()
    expect(await newCache().validateToken(other)).toBeUndefined()
  })

  it('an entry written before the tokens were hashed is valid until logout', async () => {
    const legacyToken = `legacy-${randomBytes(8).toString('hex')}`
    await newCache().collection.insertOne({ token: legacyToken, userId: 'admin', validTo: new Date(clock + 3_600_000) })
    const cache = newCache()
    expect((await cache.validateToken(legacyToken))?.userId).toBe('admin')
    await cache.invalidateToken(legacyToken)
    expect(await cache.validateToken(legacyToken)).toBeUndefined()
    expect(await cache.collection.findOne({ token: legacyToken })).toBeNull()
  })
})
