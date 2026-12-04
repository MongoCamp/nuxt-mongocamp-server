import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { buckets, collections, defineMongocampBucket, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import type { StaticServer } from './setup/static-server'
import { startStaticServer } from './setup/static-server'
import { request, isInProcess } from './setup/target'

// 3.0.0 (plan 12 phase 1): the findings of the security review (brain/codebase/security-review-3.0.md), each as an attack that must fail.
// ann and bob have `*` grants (collections and buckets, no administrate) and no role `hr`; admin is an administrator.

const staff = defineMongocampCollection({
  name: 'staff',
  schema: z.object({ name: z.string(), salary: z.number().optional(), bio: z.string().optional() }),
  fields: { salary: { read: ['hr'] }, bio: { read: ['hr'] } },
  search: ['name', 'bio'],
  audit: true,
})

const notes = defineMongocampCollection({
  name: 'notes',
  schema: z.object({ text: z.string() }),
  owner: true,
  audit: true,
})

const shots = defineMongocampBucket({ name: 'shots', owner: true })

describe.runIf(isInProcess())('the findings of the 3.0 security review', () => {
  let server: StaticServer
  let admin: string
  let ann: string
  let bob: string
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`

  beforeAll(async () => {
    server = await startStaticServer('security')
    await server.core.use(collections([staff, notes]))
    await server.core.use(buckets([shots]))
    admin = await server.token('admin')
    ann = await server.token('ann')
    bob = await server.token('bob')
    expect((await server.call(admin, 'PUT', documents('staff'), { name: 'Ada', salary: 200_000, bio: 'secret plans' })).status).toBe(200)
    expect((await server.call(ann, 'PUT', documents('notes'), { text: 'ann note' })).status).toBe(200)
    expect((await server.call(bob, 'PUT', documents('notes'), { text: 'bob note' })).status).toBe(200)
  })
  afterAll(async () => {
    await server?.close()
  })

  it('H1: refuses expressions that read hidden fields in projections and filters', async () => {
    const find = (body: Record<string, unknown>) => server.call(ann, 'POST', documents('staff'), { filter: {}, sort: {}, projection: {}, ...body })
    expect((await find({})).status).toBe(200)
    expect((await find({ projection: { x: '$$ROOT' } })).status).toBe(403)
    expect((await find({ projection: { y: { $getField: 'salary' } } })).status).toBe(403)
    expect((await find({ projection: { y: { $getField: { field: { $concat: ['sal', 'ary'] }, input: '$$CURRENT' } } } })).status).toBe(403)
    expect((await find({ filter: { $expr: { $gt: ['$$ROOT.salary', 1] } } })).status).toBe(403)
    expect((await server.call(ann, 'PATCH', `${documents('staff')}/many/update`, { filter: { salary: { $gt: 1 } }, document: { $set: { name: 'x' } } })).status).toBe(403)
    expect((await server.call(ann, 'DELETE', `${documents('staff')}/many/delete`, { salary: { $gt: 1 } })).status).toBe(403)
  })

  it('H2: distinct takes a field path, never an expression', async () => {
    expect((await server.call(ann, 'POST', '/mongodb/collections/staff/distinct/%24ROOT')).status).toBe(400)
    expect((await server.call(ann, 'POST', '/mongodb/collections/staff/distinct/name')).status).toBe(200)
  })

  it('H3: $lookup and $unionWith read other collections with their scope and hidden fields; $graphLookup is refused there', async () => {
    const aggregate = (pipeline: unknown[]) => server.call(bob, 'POST', '/mongodb/collections/notes/aggregate', { pipeline })
    const union = await aggregate([{ stage: 'unionWith', value: 'notes' }])
    expect(union.status).toBe(200)
    const texts = (await union.json() as Array<{ text: string }>).map(note => note.text)
    expect(texts).toEqual(['bob note', 'bob note'])
    const lookup = await aggregate([{ stage: 'lookup', value: { from: 'staff', pipeline: [], as: 'people' } }])
    const [first] = await lookup.json() as Array<{ people: Array<Record<string, unknown>> }>
    expect(first!.people[0]).toMatchObject({ name: 'Ada' })
    expect(first!.people[0]).not.toHaveProperty('salary')
    const graph = await aggregate([{ stage: 'graphLookup', value: { from: 'notes', startWith: '$_id', connectFromField: '_id', connectToField: '_id', as: 'all' } }])
    expect(graph.status).toBe(403)
  })

  it('H4: the history answers no hidden fields', async () => {
    const [ada] = await (await server.call(admin, 'GET', documents('staff'))).json() as Array<{ _id: { $oid: string } }>
    const id = ada!._id.$oid
    expect((await server.call(admin, 'PATCH', `${documents('staff')}/${id}/partial`, { $set: { salary: 210_000 } })).status).toBe(200)
    const history = await (await server.call(ann, 'GET', `${documents('staff')}/${id}/history`)).json() as Array<{ before?: Record<string, unknown>, after?: Record<string, unknown> }>
    expect(history.length).toBeGreaterThan(1)
    for (const record of history) {
      expect(record.before ?? {}).not.toHaveProperty('salary')
      expect(record.after ?? {}).not.toHaveProperty('salary')
    }
  })

  it('H5: a * grant reaches no internal collection or bucket', async () => {
    expect((await server.call(ann, 'GET', documents('mc_users'))).status).toBe(403)
    expect((await server.call(ann, 'POST', '/mongodb/collections/notes/aggregate', { pipeline: [{ stage: 'lookup', value: { from: 'mc_users', pipeline: [], as: 'u' } }] })).status).toBe(403)
    expect((await server.call(ann, 'GET', '/mongodb/buckets/mc_backups/files')).status).toBe(403)
    expect((await server.call(ann, 'GET', documents('shots.files'))).status).toBe(403)
    expect((await server.call(admin, 'GET', documents('mc_users'))).status).toBe(200)
  })

  it('M1: dropping, clearing or revoking an owner bucket needs administrate', async () => {
    const form = new FormData()
    form.append('file', new Blob([new TextEncoder().encode('hello')]), 'a.txt')
    expect((await server.call(ann, 'PUT', '/mongodb/buckets/shots/files', form)).status).toBe(200)
    expect((await server.call(bob, 'DELETE', '/mongodb/buckets/shots/clear')).status).toBe(403)
    expect((await server.call(bob, 'DELETE', '/mongodb/buckets/shots')).status).toBe(403)
    expect((await server.call(bob, 'DELETE', '/mongodb/buckets/shots/links')).status).toBe(403)
  })

  it('M2: copy and clear of a scoped collection need administrate', async () => {
    expect((await server.call(bob, 'POST', '/mongodb/collections/notes/copy', { target: 'mine' })).status).toBe(403)
    expect((await server.call(bob, 'DELETE', '/mongodb/collections/notes/clear')).status).toBe(403)
    expect((await server.call(admin, 'GET', `${documents('notes')}/count`)).status).toBe(200)
  })

  it('L1: a deleted document of another owner cannot be restored from its history', async () => {
    const [own] = await (await server.call(ann, 'GET', documents('notes'))).json() as Array<{ _id: { $oid: string } }>
    const id = own!._id.$oid
    const history = await (await server.call(ann, 'GET', `${documents('notes')}/${id}/history`)).json() as Array<{ _id: { $oid: string } | string, operation: string }>
    const created = history.find(record => record.operation === 'insert')!
    const auditId = typeof created._id === 'string' ? created._id : created._id.$oid
    expect((await server.call(ann, 'DELETE', `${documents('notes')}/${id}`)).status).toBe(200)
    expect((await server.call(bob, 'POST', `${documents('notes')}/${id}/history/${auditId}/restore`)).status).toBe(404)
    expect((await server.call(ann, 'POST', `${documents('notes')}/${id}/history/${auditId}/restore`)).status).toBe(200)
  })

  it('L3: q does not search a field the caller may not read', async () => {
    expect((await server.call(ann, 'GET', `${documents('staff')}?q=plans`)).status).toBe(403)
    expect((await server.call(admin, 'GET', `${documents('staff')}?q=plans`)).status).toBe(200)
  })
})

describe.runIf(isInProcess())('the rate limits of the 3.0 security review', () => {
  let server: StaticServer

  beforeAll(async () => {
    server = await startStaticServer('security_limits', { RATE_LIMIT_LOGIN: '3/15m', RATE_LIMIT_REQUESTS: '20/1m' })
  })
  afterAll(async () => {
    await server?.close()
  })

  it('M4: parallel wrong passwords do not pass the limit of failed logins together', async () => {
    const attempts = await Promise.all(Array.from({ length: 12 }, () => request('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'ann', password: 'wrong' }),
    }, server.baseUrl)))
    const statuses = attempts.map(response => response.status)
    expect(statuses.filter(status => status === 401).length).toBeLessThanOrEqual(3)
    expect(statuses.filter(status => status === 429).length).toBeGreaterThanOrEqual(9)
  })

  it('M3: a new random api key per request does not escape the request limit', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 25; i++) {
      statuses.push((await request('/mongodb/collections/notes/documents', { headers: { 'x-auth-apikey': `junk-${i}` } }, server.baseUrl)).status)
    }
    expect(statuses).toContain(429)
  })
})
