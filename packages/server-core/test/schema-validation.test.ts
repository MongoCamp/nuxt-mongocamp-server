import { type } from 'arktype'
import { Decimal128, Double, Int32, Long, ObjectId } from 'mongodb'
import * as v from 'valibot'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { DeclaredCollection, MongocampCollectionDefinition } from '../src/collections/declarations'
import { collections, CollectionRegistry, defineMongocampCollection, issuePath, toSchemaValues, validateDocument } from '../src/collections/declarations'
import type { MongocampContext } from '../src/context'
import { WriteInterceptors } from '../src/events/interceptors'
import type { WriteInterceptorPayloads } from '../src/events/interceptors'
import { MongocampError } from '../src/http/errors'

// 2.3.0 (plan 03 phase 7): the documents of declared collections are validated with their Standard Schema, whatever the library

/** The same order in three libraries: a customer, a positive whole qty with default 1, items with a sku. */
const schemas = {
  zod: z.object({ customer: z.string(), qty: z.int().min(1).default(1), items: z.array(z.object({ sku: z.string() })) }),
  valibot: v.object({ customer: v.string(), qty: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)), 1), items: v.array(v.object({ sku: v.string() })) }),
  arktype: type({ customer: 'string', qty: type('number.integer >= 1').default(1), items: type({ sku: 'string' }).array() }),
}

const declared = (schema: MongocampCollectionDefinition['schema']): DeclaredCollection => ({
  definition: defineMongocampCollection({ name: 'orders', schema }),
  databaseName: 'main',
  validation: 'error',
  behaviours: { protectedFields: [] },
  indexes: [], refs: [],
})

describe('schema values', () => {
  it('turns the numbers of the driver into numbers, large Longs and other BSON values stay', () => {
    const id = new ObjectId()
    const date = new Date()
    const decimal = Decimal128.fromString('1.5')
    const big = Long.fromString('9007199254740993')
    expect(toSchemaValues({ _id: id, a: Long.fromNumber(5), b: new Int32(2), c: new Double(1.5), d: [Long.fromNumber(1), { e: Long.fromNumber(-3) }], date, decimal, big }))
      .toEqual({ _id: id, a: 5, b: 2, c: 1.5, d: [1, { e: -3 }], date, decimal, big })
  })

  it('writes the paths of issues in dot notation, after the position of the document', () => {
    expect(issuePath(['items', 0, 'sku'])).toBe('items.0.sku')
    expect(issuePath([{ key: 'items' }, { key: 1 }], 3)).toBe('[3].items.1')
    expect(issuePath(undefined, 2)).toBe('[2]')
    expect(issuePath(undefined)).toBe('')
  })
})

describe.each(Object.entries(schemas))('validation with %s', (_library, schema) => {
  it('answers a valid document as the schema returns it, with the _id of the input and API numbers accepted', async () => {
    const id = new ObjectId()
    // the API stores whole numbers as Long
    const result = await validateDocument(declared(schema), { _id: id, customer: 'c', items: [{ sku: 's' }], qtyIgnored: Long.fromNumber(1) })
    expect(result.issues).toBeUndefined()
    expect(result).toMatchObject({ document: { _id: id, customer: 'c', qty: 1, items: [{ sku: 's' }] } })
    expect((await validateDocument(declared(schema), { customer: 'c', qty: Long.fromNumber(4), items: [] })).issues).toBeUndefined()
  })

  it('names the fields of an invalid document, after its position', async () => {
    const result = await validateDocument(declared(schema), { customer: 5, qty: Long.fromNumber(0), items: [{ sku: 's' }, {}] }, 2)
    expect(result.issues?.map(issue => issue.path).sort()).toEqual(['[2].customer', '[2].items.1.sku', '[2].qty'])
    expect(result.issues?.every(issue => issue.message !== '')).toBe(true)
  })
})

describe('validation interceptors of the feature', () => {
  const user = { userId: 'admin', password: 'x', apiKey: null, roles: [] }
  const warnings: string[] = []

  async function setup(...definitions: MongocampCollectionDefinition[]) {
    const context = {
      database: { db: (name?: string) => ({ databaseName: name ?? 'main' }) },
      config: { string: () => 'mc_' },
      collections: new CollectionRegistry(),
      interceptors: new WriteInterceptors(),
      logger: { info: () => {}, warn: (message: string) => warnings.push(message), error: () => {} },
    } as unknown as MongocampContext
    await collections(definitions).setup(context)
    return context
  }
  const insert = (collectionName: string, documents: Record<string, unknown>[], source: 'insert' | 'insertMany' | 'import' = 'insertMany', lines?: number[]): WriteInterceptorPayloads['document:beforeInsert'] =>
    ({ user, collectionName, databaseName: 'main', documents, source, ...(lines ? { lines } : {}) })

  it('refuses invalid documents in mode error with all issues, positions as index or import line', async () => {
    const context = await setup(defineMongocampCollection({ name: 'orders', schema: schemas.zod, validation: 'error' }))
    const refused = await context.interceptors.run('document:beforeInsert', insert('orders', [{ customer: 'a', items: [] }, { customer: 1, items: [] }])).catch(error => error)
    expect(refused).toBeInstanceOf(MongocampError)
    expect(refused).toMatchObject({ status: 400, issues: [{ path: '[1].customer' }] })
    const imported = await context.interceptors.run('document:beforeInsert', insert('orders', [{ customer: 1, items: [] }], 'import', [12])).catch(error => error)
    expect(imported.issues).toMatchObject([{ path: '[12].customer' }])
    expect(imported.message).toContain('line numbers')
    const single = await context.interceptors.run('document:beforeInsert', insert('orders', [{ items: [] }], 'insert')).catch(error => error)
    expect(single.issues).toMatchObject([{ path: 'customer' }])
  })

  it('writes the validated documents (defaults applied), runs after the hooks that change them', async () => {
    const context = await setup(defineMongocampCollection({ name: 'orders', schema: schemas.zod, validation: 'error' }))
    // registered after the validation, but of the stage change: runs before it and completes the document
    context.interceptors.on('document:beforeInsert', (event) => {
      event.documents[0]!.items = []
    })
    const result = await context.interceptors.run('document:beforeInsert', insert('orders', [{ customer: 'a' }], 'insert'))
    expect(result.documents).toEqual([{ customer: 'a', qty: 1, items: [] }])
  })

  it('logs invalid documents in mode warn and writes them unchanged, valid ones validated', async () => {
    const context = await setup(defineMongocampCollection({ name: 'orders', schema: schemas.zod, validation: 'warn' }))
    // the database of this context is a stub: the validator sync of the setup fails and warns, only the warnings of the write count
    warnings.length = 0
    const result = await context.interceptors.run('document:beforeInsert', insert('orders', [{ customer: 'a', items: [] }, { customer: 1, items: [] }]))
    expect(result.documents).toEqual([{ customer: 'a', qty: 1, items: [] }, { customer: 1, items: [] }])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('main:orders')
    expect(warnings[0]).toContain('[1].customer')
  })

  it('validates a replace, leaves undeclared collections and mode off alone', async () => {
    const context = await setup(
      defineMongocampCollection({ name: 'orders', schema: schemas.zod, validation: 'error' }),
      defineMongocampCollection({ name: 'drafts', schema: schemas.zod, validation: 'off' }),
    )
    const replace = (collectionName: string, document: Record<string, unknown>) => context.interceptors.run('document:beforeReplace', { user, collectionName, databaseName: 'main', filter: {}, document })
    await expect(replace('orders', { customer: 1 })).rejects.toMatchObject({ status: 400 })
    expect((await replace('orders', { customer: 'a', items: [] })).document).toEqual({ customer: 'a', qty: 1, items: [] })
    expect((await replace('drafts', { customer: 1 })).document).toEqual({ customer: 1 })
    expect((await replace('other', { customer: 1 })).document).toEqual({ customer: 1 })
  })

  it('registers no interceptor when every declaration is off', async () => {
    const context = await setup(defineMongocampCollection({ name: 'drafts', schema: schemas.zod, validation: 'off' }))
    expect(context.interceptors.has('document:beforeInsert')).toBe(false)
  })
})
