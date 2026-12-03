import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from 'citty'
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { main } from '../src/cli'
import { declarationSource } from '../src/cli/zod-source'
import { verifyPassword } from '../src/auth/password'

// 2.10.0 (plan 10 phase 16): the command line `mongocamp`, run in process against a fresh database

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'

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

describe('declaration source of introspect', () => {
  it('turns a $jsonSchema into a loose Zod schema with optional fields', () => {
    const source = declarationSource('orders', {
      bsonType: 'object',
      required: ['customer', 'qty'],
      properties: {
        'customer': { bsonType: 'string' },
        'qty': { bsonType: ['int', 'long'] },
        'note': { bsonType: ['null', 'string'] },
        'at': { bsonType: 'date' },
        'tags': { bsonType: 'array', items: { bsonType: 'string' } },
        'address': { bsonType: 'object', required: ['city'], properties: { city: { bsonType: 'string' } } },
        'odd-name': { bsonType: 'bool' },
      },
    })
    expect(source).toContain('import { ObjectId } from \'mongodb\'')
    expect(source).toContain('    _id: z.instanceof(ObjectId).optional(),')
    expect(source).toContain('    customer: z.string(),')
    expect(source).toContain('    qty: z.number(),')
    expect(source).toContain('    note: z.union([z.null(), z.string()]).optional(),')
    expect(source).toContain('    "odd-name": z.boolean().optional(),')
    // the schema source runs: a document of the collection is valid, one without a required field is not
    const schemaSource = source.slice(source.indexOf('schema: ') + 'schema: '.length, source.indexOf(',\n  validation'))

    const schema = new Function('z', 'ObjectId', `return ${schemaSource}`)(z, ObjectId) as z.ZodType
    expect(schema.safeParse({ _id: new ObjectId(), customer: 'Ada', qty: 2, tags: ['a'], address: { city: 'Berlin' }, extra: true }).success).toBe(true)
    expect(schema.safeParse({ qty: 2 }).success).toBe(false)
  })
})

describe.runIf(await reachable())('mongocamp command line', () => {
  const database = `mongocamp_cli_${randomBytes(4).toString('hex')}`
  const output: string[] = []
  const env = { ...process.env }

  const run = async (...rawArgs: string[]) => {
    output.length = 0
    await runCommand(main, { rawArgs })
    return output.join('\n')
  }

  beforeAll(async () => {
    process.env.MONGO_URL = mongoUrl
    process.env.CONNECTION_DATABASE = database
    process.env.FILTER_TIME_ZONE = 'Europe/Berlin'
    vi.spyOn(console, 'info').mockImplementation((message: unknown) => {
      output.push(String(message))
    })
    const client = new MongoClient(mongoUrl)
    await client.db(database).collection('orders').insertMany([
      { customer: 'Ada', qty: 2, at: new Date() },
      { customer: 'Bob', qty: 1, at: new Date(), note: 'fast' },
    ])
    await client.close()
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    process.env = env
    const client = new MongoClient(mongoUrl)
    await client.db(database).dropDatabase()
    await client.close()
  })

  it('creates an administrator and resets a password', async () => {
    expect(await run('admin', 'create', 'ops', '--password', 'ops-password-1')).toBe('created the administrator ops')
    const client = new MongoClient(mongoUrl)
    try {
      const ops = await client.db(database).collection('mc_users').findOne({ userId: 'ops' })
      expect(ops?.roles).toEqual(['adminRole'])
      expect((await verifyPassword('ops-password-1', String(ops?.password))).valid).toBe(true)
      await expect(run('admin', 'create', 'ops')).rejects.toThrow(/exists already/)
      expect(await run('admin', 'reset-password', 'ops')).toMatch(/^the password of ops is set to \w{24}$/)
      await expect(run('admin', 'reset-password', 'nobody')).rejects.toThrow(/nobody does not exist/)
    }
    finally {
      await client.close()
    }
  })

  it('writes a declaration for an existing collection', async () => {
    const file = join(tmpdir(), `mongocamp-introspect-${randomBytes(4).toString('hex')}.ts`)
    try {
      expect(await run('introspect', 'orders', '--out', file)).toBe(`wrote ${file} (2 of 2 documents)`)
      const source = await readFile(file, 'utf8')
      expect(source).toContain('name: "orders"')
      expect(source).toContain('    customer: z.string(),')
      expect(source).toContain('    note: z.string().optional(),')
    }
    finally {
      await rm(file, { force: true })
    }
  })

  it('lists the configurations that differ from the default, and the status', async () => {
    const diff = JSON.parse(await run('config', 'diff', '--json')) as Array<{ key: string, value: unknown, source: string }>
    expect(diff).toContainEqual(expect.objectContaining({ key: 'FILTER_TIME_ZONE', value: 'Europe/Berlin', source: 'env' }))
    const status = JSON.parse(await run('status', '--json'))
    expect(status).toMatchObject({ database, collections: expect.arrayContaining([{ name: 'orders', documents: 2 }]) })
  })
  it('shows, applies and undoes the migrations of a directory, and upserts seeds (2.11.0)', async () => {
    const dir = join(tmpdir(), `mongocamp-cli-${randomBytes(4).toString('hex')}`)
    await mkdir(join(dir, 'migrations'), { recursive: true })
    await mkdir(join(dir, 'seeds'), { recursive: true })
    try {
      await writeFile(join(dir, 'migrations', '2026-12-01-flag.mjs'), `export default {
  up: async ({ db }) => { await db.collection('orders').updateMany({}, { $set: { flagged: true } }) },
  down: async ({ db }) => { await db.collection('orders').updateMany({}, { $unset: { flagged: '' } }) },
}\n`)
      await writeFile(join(dir, 'migrations', '2026-12-02-note.ts'), `const migration: { up: (context: { db: any }) => Promise<void> } = {
  up: async ({ db }) => { await db.collection('orders').updateMany({ note: { $exists: false } }, { $set: { note: '' } }) },
}
export default migration\n`)
      await writeFile(join(dir, 'seeds', 'customers.mjs'), `export default { collection: 'customers', key: ['name'], documents: [{ name: 'Ada', city: 'London' }] }\n`)
      const migrations = ['--dir', join(dir, 'migrations'), '--collections', join(dir, 'none')]
      await mkdir(join(dir, 'none'))
      expect(await run('migrate', 'status', ...migrations)).toBe('pending  2026-12-01-flag\npending  2026-12-02-note')
      expect(await run('migrate', 'up', ...migrations, '--to', '2026-12-01-flag')).toBe('applied 2026-12-01-flag')
      expect(await run('migrate', 'up', ...migrations)).toBe('applied 2026-12-02-note')
      expect(await run('migrate', 'up', ...migrations)).toBe('nothing to apply')
      const client = new MongoClient(mongoUrl)
      try {
        expect(await client.db(database).collection('orders').countDocuments({ flagged: true })).toBe(2)
        expect(await run('migrate', 'down', ...migrations, '2026-12-01-flag')).toBe('undid 2026-12-01-flag')
        expect(await client.db(database).collection('orders').countDocuments({ flagged: true })).toBe(0)
        await expect(run('migrate', 'down', ...migrations, '2026-12-02-note')).rejects.toThrow(/has no down/)
        const statuses = JSON.parse(await run('migrate', 'status', ...migrations, '--json')) as Array<{ id: string, state: string }>
        expect(statuses.map(entry => entry.state)).toEqual(['pending', 'applied'])

        const seeds = ['--dir', join(dir, 'seeds'), '--collections', join(dir, 'none')]
        expect(await run('seed', ...seeds)).toBe('customers: 1 inserted, 0 updated, 0 unchanged')
        expect(await run('seed', ...seeds)).toBe('customers: 0 inserted, 0 updated, 1 unchanged')
        expect(await client.db(database).collection('customers').countDocuments({ name: 'Ada', city: 'London' })).toBe(1)
      }
      finally {
        await client.close()
      }
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('writes, lists and restores a backup (2.11.0)', async () => {
    const written = await run('backup', '--collections', 'orders')
    const id = /^backup (\S+): orders 2$/.exec(written)?.[1]
    expect(id).toBeDefined()
    expect(await run('backup', 'list')).toContain(`${id}  orders 2`)
    const into = `${database}_restored`
    expect(await run('restore', id!, '--into', into)).toBe(`restored into ${into}: orders 2`)
    await expect(run('restore', id!, '--into', into)).rejects.toThrow(/has documents/)
    const client = new MongoClient(mongoUrl)
    try {
      expect(await client.db(into).collection('orders').countDocuments()).toBe(2)
      await client.db(into).dropDatabase()
    }
    finally {
      await client.close()
    }
  })
})
