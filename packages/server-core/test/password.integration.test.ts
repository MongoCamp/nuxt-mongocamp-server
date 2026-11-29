import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashPassword, legacyPasswordHash, parsePasswordHash, verifyPassword } from '../src/auth/password'
import { AuthService } from '../src/auth/service'
import { ConfigStore } from '../src/config/store'
import { MongocampDatabase } from '../src/database'

// 2.0.0: salted scrypt hashes, the SHA-256 hashes of the Scala server are replaced at the next login

describe('password hashes', () => {
  it('writes a salted scrypt hash and verifies it', async () => {
    const hash = await hashPassword('secret')
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[\w+/]+=*\$[\w+/]+=*$/)
    expect(await hashPassword('secret')).not.toBe(hash)
    expect(parsePasswordHash(hash).algorithm).toBe('scrypt')
    expect(await verifyPassword('secret', hash)).toEqual({ valid: true, upgrade: false })
    expect(await verifyPassword('wrong', hash)).toEqual({ valid: false, upgrade: false })
  })

  it('verifies the SHA-256 hash of the Scala server and asks for an upgrade', async () => {
    const legacy = legacyPasswordHash('secret')
    expect(parsePasswordHash(legacy).algorithm).toBe('sha256')
    expect(await verifyPassword('secret', legacy)).toEqual({ valid: true, upgrade: true })
    expect(await verifyPassword('secret', legacy.toUpperCase())).toEqual({ valid: true, upgrade: true })
    expect(await verifyPassword('wrong', legacy)).toEqual({ valid: false, upgrade: false })
  })

  it('never accepts a stored value that cannot be read', async () => {
    for (const stored of ['', 'scrypt$', 'scrypt$x$8$1$c2FsdA==$a2V5', 'scrypt$16384$8$1$$']) {
      expect((await verifyPassword('', stored)).valid, stored).toBe(false)
    }
  })

  it('renews a hash with weaker parameters', async () => {
    const weak = `scrypt$1024$8$1$${Buffer.from('salt').toString('base64')}$`
    const { scryptSync } = await import('node:crypto')
    const stored = `${weak}${scryptSync('secret', 'salt', 32, { N: 1024, r: 8, p: 1 }).toString('base64')}`
    expect(await verifyPassword('secret', stored)).toEqual({ valid: true, upgrade: true })
  })
})

describe('login with the users of the database', () => {
  const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
  const config = new ConfigStore({ env: { CONNECTION_DATABASE: `mongocamp_unit_${randomBytes(4).toString('hex')}` } })
  const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
  const auth = new AuthService(database, config, { name: 'test', version: '0', builtAt: new Date() })
  const users = () => database.db().collection(database.internalCollectionName('users'))
  const stored = async (userId: string) => String((await users().findOne({ userId }))?.password)

  beforeAll(async () => {
    await database.connect()
    await users().insertMany([
      { userId: 'legacy', password: legacyPasswordHash('old-secret'), apiKey: null, roles: [] },
      { userId: 'basic', password: legacyPasswordHash('basic-secret'), apiKey: null, roles: [] },
    ])
  })

  afterAll(async () => {
    await database.db().dropDatabase()
    await database.close()
  })

  it('accepts a SHA-256 hash once and stores a salted hash instead, the next login uses it', async () => {
    expect((await auth.login('legacy', 'old-secret')).userProfile.user).toBe('legacy')
    const upgraded = await stored('legacy')
    expect(upgraded).toMatch(/^scrypt\$/)
    expect((await auth.login('legacy', 'old-secret')).userProfile.user).toBe('legacy')
    expect(await stored('legacy')).toBe(upgraded)
  })

  it('refuses a wrong password with either format and an unknown user the same way', async () => {
    await expect(auth.login('legacy', 'wrong')).rejects.toThrow('user or password does not exists')
    await users().insertOne({ userId: 'stillLegacy', password: legacyPasswordHash('x'), apiKey: null, roles: [] })
    await expect(auth.login('stillLegacy', 'wrong')).rejects.toThrow('user or password does not exists')
    expect(await stored('stillLegacy')).toBe(legacyPasswordHash('x'))
    await expect(auth.login('nobody', 'wrong')).rejects.toThrow('user or password does not exists')
  })

  it('stores new users and new passwords with a salted hash', async () => {
    const holder = auth.mongoHolder!
    await holder.addUser({ userId: 'fresh', password: 'pw', apiKey: null, roles: [] })
    expect(await stored('fresh')).toMatch(/^scrypt\$/)
    await holder.updatePassword('fresh', 'pw2')
    expect(await stored('fresh')).toMatch(/^scrypt\$/)
    expect((await auth.login('fresh', 'pw2')).userProfile.user).toBe('fresh')
  })

  it('remembers a Basic-auth password only while the stored hash stays the same', async () => {
    const basic = (password: string) => auth.verifyCredentials('basic', password, true)
    expect((await basic('basic-secret')).userId).toBe('basic')
    // the second request is answered from the cache: much faster than a scrypt verification
    const started = performance.now()
    for (let i = 0; i < 20; i++) {
      await basic('basic-secret')
    }
    expect((performance.now() - started) / 20).toBeLessThan(20)
    await expect(basic('wrong')).rejects.toThrow('user or password does not exists')
    await auth.mongoHolder!.updatePassword('basic', 'changed')
    await expect(basic('basic-secret')).rejects.toThrow('user or password does not exists')
    expect((await basic('changed')).userId).toBe('basic')
    await auth.mongoHolder!.deleteUser('basic')
    await expect(basic('changed')).rejects.toThrow('user or password does not exists')
  })
})
