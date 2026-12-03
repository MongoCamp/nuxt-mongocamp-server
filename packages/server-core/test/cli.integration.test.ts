import { randomBytes } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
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
})
