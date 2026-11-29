import { randomBytes } from 'node:crypto'
import { dropScalaLeftovers, QuartzCleanUpExpression } from '../src/system/scala-leftovers'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { UserInformation } from '../src/auth/model'
import { TokenCache } from '../src/auth/token-cache'
import { ConfigStore } from '../src/config/store'
import { MongocampDatabase } from '../src/database'
import { EventBus } from '../src/events/bus'
import { MongocampError } from '../src/http/errors'
import type { JobHandler } from '../src/jobs/scheduler'
import { checkCronExpression, CleanUpTokenJob, CleanUpTokenJobClass, JobScheduler, simpleClassName } from '../src/jobs/scheduler'

// the scheduler of mongocamp-server `JobPlugin.scala` on croner, with the jobs in `mc_jobs`

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const config = new ConfigStore({ env: { CONNECTION_DATABASE: `mongocamp_unit_${randomBytes(4).toString('hex')}` } })
const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
const admin: UserInformation = { userId: 'admin', password: 'x', apiKey: null, roles: ['adminRole'] }
const schedulers: JobScheduler[] = []
const runs: string[] = []
const Counting = 'test.CountingJob'

function scheduler(enabled = true, extra: Record<string, JobHandler> = {}, events = new EventBus()): JobScheduler {
  const handlers = new Map<string, JobHandler>([[Counting, (run) => {
    runs.push(run.config.name)
  }], ...Object.entries(extra)])
  const created = new JobScheduler(database, events, handlers, { enabled, refresh: false })
  schedulers.push(created)
  return created
}

beforeAll(async () => {
  await database.connect()
})

afterAll(async () => {
  schedulers.forEach(entry => entry.close())
  await database.db().dropDatabase()
  await database.close()
})

describe('cron expressions in the syntax of croner', () => {
  it('accepts 5 to 7 fields, L, W, # and nicknames, refuses the Quartz steps', () => {
    for (const expression of ['*/5 * * * *', '0 */5 * * * *', '34 34 0 1 */7 * 2029', '0 0 12 * * 5L', '0 0 12 15W * *', '0 0 12 * * 5#3', '@daily', '0 0 12 ? * MON']) {
      expect(() => checkCronExpression(expression), expression).not.toThrow()
    }
    for (const expression of ['0 0/5 * ? * * *', 'soon', '']) {
      expect(() => checkCronExpression(expression), expression).toThrow(MongocampError)
    }
    expect(simpleClassName('dev.mongocamp.server.jobs.CleanUpTokenJob')).toBe('CleanUpTokenJob')
  })
})

describe('job scheduler', () => {
  it('registers the token cleanup once', async () => {
    const first = scheduler(false)
    await first.initialize()
    const second = scheduler(false)
    await second.initialize()
    expect(await first.collection.countDocuments({ name: 'CleanUpTokenJob' })).toBe(1)
    const cleanup = first.list().find(job => job.name === 'CleanUpTokenJob')!
    expect(cleanup.cronExpression).toBe('0 */5 * * * *')
    // its handler is not in the registry of this test
    expect(cleanup.scheduleInformation).toContain('is not available')
  })

  it('leaves the Quartz expression of the Scala server alone at the start, the leftover cleanup rewrites it (2.0.0)', async () => {
    const jobs = database.db().collection('mc_jobs')
    await jobs.updateOne({ name: 'CleanUpTokenJob' }, { $set: { cronExpression: QuartzCleanUpExpression } })
    const started = scheduler(false)
    await started.initialize()
    expect(started.list().find(job => job.name === 'CleanUpTokenJob')!.cronExpression).toBe(QuartzCleanUpExpression)
    await database.db().collection('mc_jobs_triggers').insertOne({ quartz: true })
    await database.db().collection('mc_token_cache').insertMany([{ token: 'header.payload.signature', userId: 'admin' }, { token: 'a'.repeat(64), userId: 'admin' }])
    await database.db().collection('mc_configuration').insertMany([{ key: 'PLUGINS_IGNORED', value: [] }, { key: 'HTTP_CLIENT_HEADERS', value: '{}' }])
    const leftovers = await dropScalaLeftovers(database)
    expect(leftovers).toEqual({ droppedCollections: ['mc_jobs_triggers'], removedTokenEntries: 1, rewrittenJobs: 1, removedSettings: 2 })
    expect((await jobs.findOne({ name: 'CleanUpTokenJob' }))?.cronExpression).toBe(CleanUpTokenJob.cronExpression)
    expect(await database.db().collection('mc_token_cache').countDocuments()).toBe(1)
    // a second run finds nothing
    expect(await dropScalaLeftovers(database)).toEqual({ droppedCollections: [], removedTokenEntries: 0, rewrittenJobs: 0, removedSettings: 0 })
  })

  it('runs a job on its schedule and by request, not on its schedule when disabled', async () => {
    const running = scheduler(true)
    await running.initialize()
    await running.add({ name: 'everySecond', className: Counting, description: '', cronExpression: '* * * * * *', group: 'unit', priority: 1 }, admin)
    await new Promise(resolve => setTimeout(resolve, 2100))
    expect(runs.filter(name => name === 'everySecond').length).toBeGreaterThanOrEqual(1)
    const info = running.list().find(job => job.name === 'everySecond')!
    expect(info.lastScheduledFireTime).not.toBeNull()
    expect(info.scheduleInformation).toBeNull()
    await running.delete('unit', 'everySecond', admin)

    const disabled = scheduler(false)
    await disabled.initialize()
    await disabled.add({ name: 'disabled', className: Counting, description: 'd', cronExpression: '* * * * * *', group: 'unit', priority: 1 }, admin)
    await new Promise(resolve => setTimeout(resolve, 1200))
    expect(runs).not.toContain('disabled')
    expect(disabled.list().find(job => job.name === 'disabled')!.scheduleInformation).toContain('scheduler is disabled')
    expect(disabled.execute('unit', 'disabled')).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(runs).toContain('disabled')
    await disabled.delete('unit', 'disabled', admin)
  }, 10_000)

  it('reads the changes of another instance with the refresh and lists a stored invalid expression as not scheduled', async () => {
    const one = scheduler(false)
    const two = scheduler(false)
    await one.initialize()
    await two.initialize()
    await one.add({ name: 'shared', className: Counting, description: '', cronExpression: '0 0 * * *', group: 'unit', priority: 1 }, admin)
    expect(two.list().some(job => job.name === 'shared')).toBe(false)
    await two.refresh()
    expect(two.list().find(job => job.name === 'shared')?.cronExpression).toBe('0 0 * * *')
    await one.collection.updateOne({ name: 'shared' }, { $set: { cronExpression: '0 0/5 * ? * * *' } })
    await two.refresh()
    expect(two.list().find(job => job.name === 'shared')).toMatchObject({ nextScheduledFireTime: null })
    expect(two.list().find(job => job.name === 'shared')?.scheduleInformation).toContain('cron expression is invalid')
    await one.delete('unit', 'shared', admin)
    await two.refresh()
    expect(two.list().some(job => job.name === 'shared')).toBe(false)
  })

  it('schedules the stored jobs of a handler that is registered after the start, and stops them when it is removed', async () => {
    const Late = 'test.LateJob'
    const late: string[] = []
    const jobs = scheduler(true)
    await jobs.initialize()
    await jobs.collection.insertOne({ name: 'late', className: Late, description: '', cronExpression: '* * * * * *', group: 'unit', priority: 1 })
    await jobs.refresh()
    expect(jobs.list().find(job => job.name === 'late')?.scheduleInformation).toContain('is not available')

    const remove = jobs.registerHandler(Late, (run) => {
      late.push(run.config.name)
    })
    expect(jobs.classes()).toContain(Late)
    expect(jobs.list().find(job => job.name === 'late')?.scheduleInformation).toBeNull()
    await new Promise(resolve => setTimeout(resolve, 1500))
    expect(late.length).toBeGreaterThanOrEqual(1)

    remove()
    const count = late.length
    expect(jobs.classes()).not.toContain(Late)
    expect(jobs.list().find(job => job.name === 'late')?.scheduleInformation).toContain('is not available')
    await new Promise(resolve => setTimeout(resolve, 1200))
    expect(late.length).toBe(count)
    await jobs.collection.deleteOne({ name: 'late' })
  }, 10_000)

  it('publishes the job events', async () => {
    const events = new EventBus()
    const names: string[] = []
    for (const name of ['job:create', 'job:update', 'job:delete', 'job:executed'] as const) {
      events.on(name, (event) => {
        names.push(event.name)
      })
    }
    const jobs = scheduler(false, {}, events)
    await jobs.initialize()
    const job = { name: 'evented', className: Counting, description: '', cronExpression: '0 0 * * *', group: 'unit', priority: 1 }
    await jobs.add(job, admin)
    await jobs.update('unit', 'evented', { ...job, description: 'changed' }, admin)
    jobs.execute('unit', 'evented')
    await new Promise(resolve => setTimeout(resolve, 20))
    await jobs.delete('unit', 'evented', admin)
    expect(names).toEqual(['job:create', 'job:update', 'job:executed', 'job:delete'])
  })

  it('removes the expired entries of the token cache with the cleanup job', async () => {
    const tokens = new TokenCache(database, config, async () => admin)
    await tokens.createIndexes()
    const collection = database.db().collection('mc_token_cache')
    await collection.insertMany([
      { token: `expired-${randomBytes(4).toString('hex')}`, userId: 'admin', validTo: new Date(Date.now() - 60_000) },
      { token: `valid-${randomBytes(4).toString('hex')}`, userId: 'admin', validTo: new Date(Date.now() + 60_000) },
    ])
    const jobs = scheduler(false, { [CleanUpTokenJobClass]: async () => {
      await tokens.cleanUp()
    } })
    await jobs.initialize()
    jobs.execute(CleanUpTokenJob.group, CleanUpTokenJob.name)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(await collection.countDocuments({ token: /^expired-/ })).toBe(0)
    expect(await collection.countDocuments({ token: /^valid-/ })).toBe(1)
  })
})
