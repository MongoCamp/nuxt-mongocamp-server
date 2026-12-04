import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backoffDelay } from '../src/jobs/queue'
import type { TestServer } from '../src/testing'
import { createMongocampTestServer } from '../src/testing'

// 3.0.0 (plan 12 phase 29): the job queue — exactly-once claim with two instances, retries and dead letter, delay, dedupe, a crashed
// instance whose lease runs out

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

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

const fast = { QUEUE_POLL_INTERVAL: 50, QUEUE_LEASE: 2000 }

describe('backoff', () => {
  it('doubles from the first delay, fixed stays, capped at an hour', () => {
    expect([1, 2, 3, 4].map(attempt => backoffDelay({ type: 'exponential', delayMs: 100 }, attempt))).toEqual([100, 200, 400, 800])
    expect(backoffDelay({ type: 'fixed', delayMs: 100 }, 5)).toBe(100)
    expect(backoffDelay({ type: 'exponential', delayMs: 1000 }, 40)).toBe(3_600_000)
  })
})

describe.runIf(await reachable())('job queue', () => {
  let one: TestServer
  let two: TestServer

  beforeAll(async () => {
    one = await createMongocampTestServer({ config: fast })
    two = await createMongocampTestServer({ database: one.database, keepDatabase: true, config: fast })
  })
  afterAll(async () => {
    await two?.close()
    await one?.close()
  })

  it('runs every job once with two instances', async () => {
    const runs: Array<[string, number]> = []
    const stops = [one, two].map(server => server.core.queue.handle<{ n: number }>('count', async ({ payload }) => {
      runs.push([server === one ? 'one' : 'two', payload.n])
      await new Promise(resolve => setTimeout(resolve, 5))
    }))
    for (let n = 0; n < 40; n++) {
      await one.core.enqueue('count', { n })
    }
    await until(() => runs.length >= 40)
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(runs.map(([, n]) => n).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, n) => n))
    expect(new Set(runs.map(([instance]) => instance)).size).toBe(2)
    expect((await one.core.queue.counts()).done).toBe(40)
    stops.forEach(stop => stop())
  })

  it('retries with backoff and keeps a job that failed every time as failed; an administrator retries it', async () => {
    let calls = 0
    const failures: string[] = []
    one.core.events.on('queue:failed', ({ job }) => {
      failures.push(job.name)
    })
    const stop = one.core.queue.handle('flaky', () => {
      calls += 1
      throw new Error(`boom ${calls}`)
    })
    const job = await one.core.enqueue('flaky', null, { retries: 2, backoff: { delayMs: 10 } })
    await until(async () => (await one.core.queue.list({ state: 'failed', name: 'flaky' }, 0, 10)).total === 1)
    expect(calls).toBe(3)
    expect(failures).toEqual(['flaky'])
    const [failed] = (await one.core.queue.list({ state: 'failed', name: 'flaky' }, 0, 10)).jobs
    expect(failed).toMatchObject({ id: job.id, attempts: 3, maxAttempts: 3, lastError: 'boom 3' })
    // over the API: retry runs it again
    stop()
    const fixed = one.core.queue.handle('flaky', () => undefined)
    expect((await one.admin.fetch(`/system/queue/${job.id}/retry`, { method: 'POST' })).status).toBe(200)
    await until(async () => (await one.core.queue.list({ state: 'done', name: 'flaky' }, 0, 10)).total === 1)
    expect((await one.admin.fetch(`/system/queue/${job.id}/retry`, { method: 'POST' })).status).toBe(404)
    const listed = await (await one.admin.fetch('/system/queue?name=flaky')).json() as Array<{ id: string, state: string }>
    expect(listed).toMatchObject([{ id: job.id, state: 'done' }])
    expect((await one.admin.fetch(`/system/queue/${job.id}`, { method: 'DELETE' })).status).toBe(200)
    expect((await one.admin.fetch('/system/queue?state=nonsense')).status).toBe(400)
    fixed()
  })

  it('waits for the delay and dedupes by key while a job is active', async () => {
    const runs: number[] = []
    const stop = one.core.queue.handle('later', () => {
      runs.push(Date.now())
    })
    const start = Date.now()
    const first = await one.core.enqueue('later', { a: 1 }, { delay: 400, key: 'once' })
    const second = await one.core.enqueue('later', { a: 2 }, { delay: 400, key: 'once' })
    expect(second.id).toBe(first.id)
    await until(() => runs.length === 1)
    expect(runs[0]! - start).toBeGreaterThanOrEqual(380)
    // done: the key is free again (the state is written after the handler returned)
    await until(async () => (await one.core.queue.collection.findOne({ _id: new ObjectId(first.id) }))?.state === 'done')
    const third = await one.core.enqueue('later', { a: 3 }, { key: 'once' })
    expect(third.id).not.toBe(first.id)
    await until(() => runs.length === 2)
    stop()
    await expect(one.core.enqueue('later', null, { delay: 'soon' })).rejects.toThrow(/duration/)
  })

  it('runs a job again whose instance crashed (the lease ran out)', async () => {
    const { id } = await one.core.enqueue('crash', { step: 1 })
    // an instance claimed it and died: running with a lease in the past
    await one.core.queue.collection.updateOne({ _id: new ObjectId(id) }, { $set: { state: 'running', attempts: 1, lockedBy: 'dead', lockedUntil: new Date(Date.now() - 1000) } })
    const attempts: number[] = []
    const stop = two.core.queue.handle('crash', ({ attempt }) => {
      attempts.push(attempt)
    })
    await until(() => attempts.length === 1)
    expect(attempts).toEqual([2])
    stop()
  })
})
