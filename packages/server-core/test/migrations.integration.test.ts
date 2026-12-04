import { randomBytes } from 'node:crypto'
import { MongoClient } from 'mongodb'
import { afterAll, describe, expect, it } from 'vitest'
import type { MigrationDefinition, MongocampServer } from '../src'
import { createMongocampServer, defineMongocampMigration, migrations } from '../src'
import { tryLock } from '../src/system/lock'

// 2.11.0 (plan 11 phase 1): migrations — applied once and in order, recorded, failures stop the start, one instance runs them (lease)

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const replicaSetUrl = process.env.MONGO_RS_URL

async function reachable(): Promise<boolean> {
  const client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 1000 })
  try {
    await client.connect()
    return true
  }
  catch {
    return false
  }
  finally {
    await client.close()
  }
}

const warnings: string[] = []
const quiet = { info: () => {}, warn: (message: string) => warnings.push(message), error: () => {} }

function start(database: string, config: Record<string, unknown> = {}, uri = mongoUrl): Promise<MongocampServer> {
  return createMongocampServer({ env: {}, connectionUri: uri, configRefresh: false, jobs: { enabled: false, refresh: false }, featureSwitches: false, logger: quiet, config: { CONNECTION_DATABASE: database, ...config } })
}

describe('migration definitions', () => {
  it('needs up() and ids that are unique', async () => {
    expect(() => defineMongocampMigration({ id: 'a' } as unknown as MigrationDefinition)).toThrow(/up\(\)/)
    const { resolveMigrations } = await import('../src/migrations/definition')
    expect(() => resolveMigrations([{ up: () => {} }])).toThrow(/no id/)
    expect(() => resolveMigrations([{ id: 'a', up: () => {} }, { id: 'a', up: () => {} }])).toThrow(/twice/)
    expect(resolveMigrations([{ id: 'b', up: () => {} }, { id: 'a', up: () => {} }]).map(entry => entry.id)).toEqual(['a', 'b'])
  })
})

describe.runIf(await reachable())('migrations', () => {
  const database = `mongocamp_migrations_${randomBytes(4).toString('hex')}`
  const client = new MongoClient(mongoUrl)
  const servers: MongocampServer[] = []

  const run = async (definitions: MigrationDefinition[], config: Record<string, unknown> = {}) => {
    const server = await start(database, config)
    servers.push(server)
    await server.use(migrations(definitions, { pollMs: 50 }))
    return server
  }

  afterAll(async () => {
    await Promise.allSettled(servers.map(server => server.close()))
    await client.db(database).dropDatabase().catch(() => undefined)
    await client.close()
  })

  it('applies pending migrations once, in the order of their ids, and records them', async () => {
    const order: string[] = []
    const definitions: MigrationDefinition[] = [
      { id: '2026-12-02-second', up: async ({ db }) => {
        order.push('second')
        await db.collection('people').updateMany({}, { $set: { active: true } })
      } },
      { id: '2026-12-01-first', description: 'people', up: async ({ db }) => {
        order.push('first')
        await db.collection('people').insertOne({ name: 'Ada' })
      } },
    ]
    const server = await run(definitions)
    expect(order).toEqual(['first', 'second'])
    expect(await client.db(database).collection('people').findOne({}, { projection: { _id: 0 } })).toEqual({ name: 'Ada', active: true })
    const status = await server.context.migrations!.status()
    expect(status.map(entry => [entry.id, entry.state])).toEqual([['2026-12-01-first', 'applied'], ['2026-12-02-second', 'applied']])
    expect(status[0]!.record).toMatchObject({ description: 'people', checksum: expect.any(String), durationMs: expect.any(Number) })
    expect(server.context.migrations!.done).toBe(true)
    // a second start runs nothing
    await run(definitions)
    expect(order).toEqual(['first', 'second'])
  })

  it('stops at a failure, records it and tries it again on the next run', async () => {
    let fail = true
    const definitions: MigrationDefinition[] = [
      { id: '2026-12-03-fails', up: () => {
        if (fail) {
          throw new Error('broken data')
        }
      } },
      { id: '2026-12-04-after', up: () => {} },
    ]
    await expect(run(definitions)).rejects.toThrow(/the migration 2026-12-03-fails failed: broken data/)
    const records = await client.db(database).collection('mc_migrations').find({ _id: { $in: ['2026-12-03-fails', '2026-12-04-after'] } as never }).toArray()
    expect(records).toEqual([expect.objectContaining({ _id: '2026-12-03-fails', error: 'broken data' })])
    fail = false
    const server = await run(definitions)
    expect((await server.context.migrations!.status()).filter(entry => entry.id >= '2026-12-03').map(entry => entry.state)).toEqual(['applied', 'applied'])
  })

  it('runs each migration once when two instances start at the same time', async () => {
    const definitions: MigrationDefinition[] = ['a', 'b', 'c'].map(name => ({
      id: `2026-12-05-${name}`,
      up: async ({ db }) => {
        await db.collection('counters').updateOne({ _id: name as never }, { $inc: { runs: 1 } }, { upsert: true })
        await new Promise(resolve => setTimeout(resolve, 100))
      },
    }))
    const [first, second] = await Promise.all([start(database), start(database)])
    servers.push(first, second)
    await Promise.all([first.use(migrations(definitions, { pollMs: 20 })), second.use(migrations(definitions, { pollMs: 20 }))])
    expect(await client.db(database).collection('counters').find({}).sort({ _id: 1 }).toArray()).toEqual([
      { _id: 'a', runs: 1 },
      { _id: 'b', runs: 1 },
      { _id: 'c', runs: 1 },
    ])
    expect(first.context.migrations!.done && second.context.migrations!.done).toBe(true)
  })

  it('waits for an instance that holds the lock and takes over a lease that ran out', async () => {
    const server = await start(database)
    servers.push(server)
    // another instance holds the lock and dies: no heartbeat, the lease runs out after a second (long enough that the check below runs
    // before it ends, also on a busy machine)
    const expiresAt = Date.now() + 1000
    await client.db(database).collection('mc_locks').insertOne({ _id: 'migrations' as never, owner: 'dead', acquiredAt: new Date(), expiresAt: new Date(expiresAt) })
    expect(await tryLock(server.context.database, 'migrations')).toBeUndefined()
    let ran = false
    await server.use(migrations([{ id: '2026-12-06-late', up: () => {
      ran = true
    } }], { pollMs: 50 }))
    expect(ran).toBe(true)
    // it waited for the lease of the dead instance
    expect(Date.now()).toBeGreaterThanOrEqual(expiresAt)
    expect(await client.db(database).collection('mc_locks').countDocuments()).toBe(0)
  })

  it('refuses to start with pending migrations in check mode, and only registers them when off', async () => {
    const pending: MigrationDefinition[] = [{ id: '2026-12-07-pending', up: () => {} }]
    await expect(run(pending, { MIGRATIONS_ON_START: 'check' })).rejects.toThrow(/pending migrations \(2026-12-07-pending\)/)
    const off = await run(pending, { MIGRATIONS_ON_START: 'off' })
    expect((await off.context.migrations!.pending()).map(entry => entry.id)).toEqual(['2026-12-07-pending'])
    await expect(run(pending, { MIGRATIONS_ON_START: 'sometimes' })).rejects.toThrow(/run, check or off/)
  })

  it('warns about a changed migration and undoes one with down()', async () => {
    const id = '2026-12-08-reversible'
    await run([{ id, up: async ({ db }) => {
      await db.collection('flags').insertOne({ _id: 'x' as never })
    }, down: async ({ db }) => {
      await db.collection('flags').deleteOne({ _id: 'x' as never })
    } }])
    warnings.length = 0
    const changed = await run([{ id, up: async ({ db }) => {
      await db.collection('flags').insertOne({ _id: 'y' as never })
    }, down: async ({ db }) => {
      await db.collection('flags').deleteOne({ _id: 'x' as never })
    } }])
    expect(warnings.some(warning => warning.includes(`the migration ${id} was changed`))).toBe(true)
    expect((await changed.context.migrations!.status()).find(entry => entry.id === id)?.state).toBe('changed')
    await changed.context.migrations!.down(id)
    expect(await client.db(database).collection('flags').countDocuments()).toBe(0)
    expect((await changed.context.migrations!.status()).find(entry => entry.id === id)?.state).toBe('pending')
    await expect(changed.context.migrations!.down(id)).rejects.toThrow(/not applied/)
  })

  it('uses the server collection with the rules of the API as system', async () => {
    const server = await run([{ id: '2026-12-09-server-collection', up: async ({ collection }) => {
      await collection('notes').insert({ text: 'hello' })
    } }])
    expect(await server.collection('notes', { user: 'system' }).count({ text: 'hello' })).toBe(1)
  })
})

describe.runIf(replicaSetUrl !== undefined)('transactional migrations (replica set)', () => {
  const database = `mongocamp_migrations_tx_${randomBytes(4).toString('hex')}`

  it('rolls every write of the migration back when it throws', async () => {
    const server = await start(database, {}, replicaSetUrl)
    const client = new MongoClient(replicaSetUrl!)
    try {
      await client.db(database).createCollection('items')
      await expect(server.use(migrations([{ id: '2026-12-10-tx', transaction: true, up: async ({ db, session }) => {
        await db.collection('items').insertOne({ name: 'kept?' }, { session: session! })
        throw new Error('rollback')
      } }]))).rejects.toThrow(/rollback/)
      expect(await client.db(database).collection('items').countDocuments()).toBe(0)
      expect(await client.db(database).collection('mc_migrations').findOne({ _id: '2026-12-10-tx' as never })).toMatchObject({ error: 'rollback' })
    }
    finally {
      await server.close()
      await client.db(database).dropDatabase().catch(() => undefined)
      await client.close()
    }
  })
})
