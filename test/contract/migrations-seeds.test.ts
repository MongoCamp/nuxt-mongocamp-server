import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrations, seeds } from '@sfxcode/mongocamp-server-core'
import type { StaticServer } from './setup/static-server'
import { startStaticServer } from './setup/static-server'
import { isInProcess } from './setup/target'

// 2.11.0 (plan 11 phases 1–4): migrations and seeds over HTTP — the admin routes, the lock, the records

describe.runIf(isInProcess())('migrations and seeds', () => {
  let server: StaticServer

  beforeAll(async () => {
    server = await startStaticServer('migrations', { SEED_ON_START: true })
    await server.core.use(migrations([
      { id: '2026-12-01-first', description: 'settings', up: async ({ db }) => {
        await db.collection('settings').insertOne({ key: 'theme', value: 'dark' })
      } },
      { id: '2026-12-02-second', up: async ({ collection }) => {
        await collection('notes').insert({ text: 'migrated' })
      }, down: async ({ db }) => {
        await db.collection('notes').deleteMany({ text: 'migrated' })
      } },
    ]))
    await server.core.use(seeds([{ collection: 'tags', key: ['name'], documents: [{ name: 'news' }, { name: 'sport' }] }]))
  })
  afterAll(async () => {
    await server?.close()
  })

  it('lists the applied migrations to administrators only', async () => {
    const response = await server.call(await server.token('admin'), 'GET', '/system/migrations')
    expect(response.status).toBe(200)
    const statuses = await response.json() as Array<{ id: string, state: string, defined: boolean, reversible: boolean, record?: { checksum: string, finishedAt?: string } }>
    expect(statuses.map(entry => [entry.id, entry.state, entry.reversible])).toEqual([['2026-12-01-first', 'applied', false], ['2026-12-02-second', 'applied', true]])
    expect(statuses[0]!.record).toMatchObject({ checksum: expect.any(String), finishedAt: expect.any(String) })
    expect((await server.call(await server.token('ann'), 'GET', '/system/migrations')).status).toBe(403)
    expect((await server.call(await server.token('ann'), 'POST', '/system/migrations/run')).status).toBe(403)
  })

  it('runs pending migrations by request', async () => {
    await server.core.context.migrations!.down('2026-12-02-second')
    expect((await server.call(await server.token('admin'), 'GET', '/system/migrations')).status).toBe(200)
    const run = await server.call(await server.token('admin'), 'POST', '/system/migrations/run', { to: '2026-12-02-second' })
    expect(await run.json()).toEqual({ applied: ['2026-12-02-second'] })
    expect(await (await server.call(await server.token('admin'), 'POST', '/system/migrations/run')).json()).toEqual({ applied: [] })
    expect(await server.core.collection('notes', { user: 'system' }).count({ text: 'migrated' })).toBe(1)
  })

  it('is ready once the migrations are applied', async () => {
    const ready = await server.call(await server.token('admin'), 'GET', '/health/ready')
    expect(ready.status).toBe(200)
    expect((await ready.json() as { checks: unknown[] }).checks).toContainEqual({ name: 'migrations', ok: true })
  })

  it('upserted the seeds at the start', async () => {
    const tags = await (await server.call(await server.token('ann'), 'GET', '/mongodb/collections/tags/documents?sort=name')).json() as Array<{ name: string }>
    expect(tags.map(tag => tag.name)).toEqual(['news', 'sport'])
  })
})
