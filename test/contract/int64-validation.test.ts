import { Double, Int32, Long } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import type { StaticServer } from './setup/static-server'
import { startStaticServer } from './setup/static-server'
import { isInProcess } from './setup/target'

// 3.0.0 (plan 12 phase 18): an Int64 written to a declared collection stays an Int64 after the schema validation. The API decodes a whole
// number as Int64 (Scala parity, `decodeAny`) and stores it so in undeclared collections and with validation 'warn'; with 'error' 2.x wrote
// the answer of the schema, which sees plain numbers, so the driver stored Int32 — and 3.0 makes 'error' the default.

const counters = defineMongocampCollection({
  name: 'counters',
  schema: z.object({ name: z.string(), total: z.number(), parts: z.array(z.number()).default([]), nested: z.object({ hits: z.number() }).optional(), ratio: z.number().optional() }),
})

describe.runIf(isInProcess())('Int64 after schema validation', () => {
  let server: StaticServer

  beforeAll(async () => {
    server = await startStaticServer('int64')
    await server.core.use(collections([counters]))
  })
  afterAll(async () => {
    await server?.close()
  })

  it('keeps Int64 ($numberLong and plain whole numbers), Int32 ($numberInt) and doubles, in nested fields and arrays too', async () => {
    const admin = await server.token('admin')
    const body = { name: 'a', total: { $numberLong: '5' }, parts: [{ $numberLong: '1' }, 2, { $numberInt: '3' }], nested: { hits: { $numberLong: '12' } }, ratio: 2.5 }
    const created = await server.call(admin, 'PUT', '/mongodb/collections/counters/documents', body)
    expect(created.status, await created.clone().text()).toBe(200)
    const stored = await server.core.context.database.db().collection('counters').findOne({ name: 'a' }, { promoteLongs: false, promoteValues: false })
    expect(stored!.total).toBeInstanceOf(Long)
    expect(String(stored!.total)).toBe('5')
    expect(stored!.parts[0]).toBeInstanceOf(Long)
    expect(stored!.parts[1]).toBeInstanceOf(Long)
    expect(stored!.parts[2]).toBeInstanceOf(Int32)
    expect(stored!.nested.hits).toBeInstanceOf(Long)
    expect(stored!.ratio).toBeInstanceOf(Double)
    const read = await (await server.call(admin, 'GET', '/mongodb/collections/counters/documents?extendedJson=canonical')).json() as Array<Record<string, unknown>>
    expect(read[0]).toMatchObject({ total: { $numberLong: '5' }, parts: [{ $numberLong: '1' }, { $numberLong: '2' }, { $numberInt: '3' }], ratio: { $numberDouble: '2.5' } })
  })

  it('keeps an Int64 in a replace', async () => {
    const admin = await server.token('admin')
    const [first] = await (await server.call(admin, 'GET', '/mongodb/collections/counters/documents')).json() as Array<{ _id: { $oid: string } }>
    const replaced = await server.call(admin, 'PATCH', `/mongodb/collections/counters/documents/${first!._id.$oid}`, { name: 'a', total: { $numberLong: '7' } })
    expect(replaced.status, await replaced.clone().text()).toBe(200)
    const stored = await server.core.context.database.db().collection('counters').findOne({ name: 'a' }, { promoteLongs: false, promoteValues: false })
    expect(stored!.total).toBeInstanceOf(Long)
  })
})
