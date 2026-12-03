import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import type { EventName, MongocampEvent } from '@sfxcode/mongocamp-server-core'
import { call, documentsPath } from './setup/http'
import { adminCredentials, CountingTestJob } from './setup/seed'
import { apis, bearer, isInProcess, loginToken, request, startExtraServer, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/JobSuite.scala` (cron expressions in the syntax of croner), plus the events of the routes

const suffix = randomBytes(3).toString('hex')
let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

const jobs = () => apis({ accessToken: adminToken }).jobApi
const runsOf = (manual?: boolean) => withDatabase(db => db.collection('jobRuns').countDocuments(manual === undefined ? {} : { manual }))
const sleep = (millis: number) => new Promise(resolve => setTimeout(resolve, millis))

describe.runIf(isInProcess())('jobs (JobSuite)', () => {
  const group = `NewGroup_${suffix}`
  const config = { name: 'RandomNewJobName', className: CountingTestJob.className, description: 'registeredJob', cronExpression: '34 34 0 1 */7 * 2029', group, priority: 1 }

  it('runs the job on its schedule', async () => {
    const deadline = Date.now() + 7000
    while ((await runsOf(false)) === 0 && Date.now() < deadline) {
      await sleep(250)
    }
    expect(await runsOf(false)).toBeGreaterThan(0)
  }, 10_000)

  it('lists the classes and the jobs for admins', async () => {
    // 2.11.0: the backup job is a class of the server too
    expect(await jobs().possibleJobsList()).toEqual(['dev.mongocamp.server.jobs.CleanUpTokenJob', 'dev.mongocamp.server.test.CountingTestJob', 'mongocamp.BackupJob'])
    const list = await jobs().jobsList()
    const counting = list.find(job => job.name === 'CountingTestJob')!
    expect(counting).toMatchObject({ jobClassName: CountingTestJob.className, group: 'Default', cronExpression: '*/5 * * * * *' })
    expect(counting.description ?? null).toBeNull()
    expect(counting.nextScheduledFireTime).toBeInstanceOf(Date)
    expect(list.find(job => job.name === 'CleanUpTokenJob')).toMatchObject({ group: 'CleanUp', cronExpression: '0 */5 * * * *', priority: 10 })
  })

  it('executes a job by request', async () => {
    const before = await runsOf(true)
    expect((await jobs().executeJob({ jobGroup: 'Default', jobName: 'CountingTestJob' })).value).toBe(true)
    await sleep(300)
    expect(await runsOf(true)).toBeGreaterThan(before)
    const missing = await call(adminToken, 'POST', '/system/jobs/Default/missing')
    expect([missing.status, missing.headers.get('x-error-code')]).toEqual([404, '4041'])
  })

  it('registers, updates and deletes a job', async () => {
    const registered = await jobs().registerJob({ jobConfig: config })
    expect(registered).toMatchObject({ name: config.name, group, jobClassName: config.className, cronExpression: config.cronExpression, description: 'registeredJob' })
    expect(registered.nextScheduledFireTime!.getFullYear()).toBeGreaterThanOrEqual(2028)

    const again = await call(adminToken, 'PUT', '/system/jobs', config)
    expect([again.status, again.headers.get('x-error-code'), again.headers.get('x-error-message')]).toEqual([412, '4121', `RandomNewJobName with group ${group} is already added.`])

    const changed = { ...config, name: 'RandomNewJobNameChanged', description: 'Changed Description' }
    expect(await jobs().updateJob({ jobGroup: group, jobName: 'RandomNewJobName', jobConfig: changed })).toMatchObject({ name: changed.name, description: 'Changed Description' })
    const missing = await call(adminToken, 'PATCH', `/system/jobs/${group}/FreakyName`, changed)
    expect([missing.status, missing.headers.get('x-error-message')]).toEqual([404, `FreakyName with group ${group} does not exists.`])

    expect((await jobs().jobsList()).filter(job => job.group === group).map(job => job.name)).toEqual(['RandomNewJobNameChanged'])
    expect((await jobs().deleteJob({ jobGroup: group, jobName: 'RandomNewJobNameChanged' })).value).toBe(true)
    // 2.0.0: a job that does not exist is 404 (1.x answered false)
    const deletedAgain = await call(adminToken, 'DELETE', `/system/jobs/${group}/RandomNewJobNameChanged`)
    expect([deletedAgain.status, deletedAgain.headers.get('x-error-code')]).toEqual([404, '4041'])
    expect((await jobs().jobsList()).some(job => job.group === group)).toBe(false)
  })

  it('takes the simple class name for an empty name and refuses an unknown class and an invalid expression', async () => {
    const named = await jobs().registerJob({ jobConfig: { ...config, name: '', group: `${group}_empty` } })
    expect(named.name).toBe('CountingTestJob')
    await jobs().deleteJob({ jobGroup: `${group}_empty`, jobName: 'CountingTestJob' })
    const unknown = await call(adminToken, 'PUT', '/system/jobs', { ...config, className: 'dev.mongocamp.Unknown' })
    expect([unknown.status, unknown.headers.get('x-error-code')]).toEqual([404, '4042'])
    // the Quartz syntax of the Scala server is not accepted
    const quartz = await call(adminToken, 'PUT', '/system/jobs', { ...config, cronExpression: '0 0/5 * ? * * *' })
    expect(quartz.status).toBe(400)
    const incomplete = await call(adminToken, 'PUT', '/system/jobs', { name: 'x' })
    expect([incomplete.status, incomplete.headers.get('x-error-code')]).toEqual([400, '4001'])
  })

  it.each([
    ['GET', '/system/jobs'],
    ['GET', '/system/jobs/classes'],
    ['POST', '/system/jobs/Default/CountingTestJob'],
    ['PUT', '/system/jobs', { ...config }],
    ['PATCH', `/system/jobs/${group}/RandomNewJobName`, { ...config }],
    ['DELETE', `/system/jobs/${group}/RandomNewJobNameChanged`],
  ])('%s %s needs an admin', async (method, path, body?) => {
    const response = await call(userToken, method, path, body)
    expect([response.status, response.headers.get('x-error-message')]).toEqual([403, 'user not authorized for request'])
  })
})

describe.runIf(isInProcess())('jobs of a host (2.1.0)', () => {
  it('JOBS_ENABLED=false keeps the instance from running the jobs on their schedule', async () => {
    const server = await startExtraServer({ JOBS_ENABLED: false }, { jobs: { enabled: true, refresh: false } })
    try {
      const token = await loginToken(adminCredentials, server.baseUrl)
      const list = await apis({ accessToken: token }, server.baseUrl).jobApi.jobsList()
      expect(list.find(job => job.name === 'CleanUpTokenJob')?.scheduleInformation).toContain('scheduler is disabled')
    }
    finally {
      await server.close()
    }
  })

  it('takes a handler after the start with registerJobHandler', async () => {
    const server = await startExtraServer({}, { jobs: { enabled: true, refresh: false } })
    const className = `dev.mongocamp.server.test.Late_${suffix}`
    try {
      const token = await loginToken(adminCredentials, server.baseUrl)
      const jobApi = apis({ accessToken: token }, server.baseUrl).jobApi
      const config = { name: `Late_${suffix}`, className, description: '', cronExpression: '0 0 1 1 *', group: `Late_${suffix}`, priority: 1 }
      const unknown = await request('/system/jobs', { method: 'PUT', body: JSON.stringify(config), headers: { ...bearer(token), 'content-type': 'application/json' } }, server.baseUrl)
      expect(unknown.status).toBe(404)

      const runs: boolean[] = []
      const remove = server.core.registerJobHandler(className, (run) => {
        runs.push(run.manual)
      })
      expect(await jobApi.possibleJobsList()).toContain(className)
      await jobApi.registerJob({ jobConfig: config })
      await jobApi.executeJob({ jobGroup: config.group, jobName: config.name })
      await sleep(100)
      expect(runs).toEqual([true])
      await jobApi.deleteJob({ jobGroup: config.group, jobName: config.name })
      remove()
      expect(await jobApi.possibleJobsList()).not.toContain(className)
    }
    finally {
      await server.close()
    }
  })
})

describe.runIf(isInProcess())('events', () => {
  it('publishes the events of the routes with the user and the old values', async () => {
    const received: Array<MongocampEvent<EventName>> = []
    const listener = (event: MongocampEvent<EventName>) => {
      received.push(event)
    }
    const names: EventName[] = ['server:started', 'user:login', 'document:create', 'document:update', 'document:delete', 'collection:clear']
    const server = await startExtraServer({}, { on: Object.fromEntries(names.map(name => [name, listener])) })
    try {
      const token = await loginToken(adminCredentials, server.baseUrl)
      const collection = `events_${suffix}`
      const send = (method: string, path: string, body?: unknown) =>
        request(path, { method, headers: { ...bearer(token), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, server.baseUrl)
      const insert = await (await send('PUT', documentsPath(collection), { _id: 'e1', value: 1 })).json()
      await send('PATCH', documentsPath(collection, '/e1/partial'), { value: 2 })
      await send('DELETE', documentsPath(collection, '/e1'))
      await send('DELETE', `/mongodb/collections/${collection}/clear`)
      // a listener that fails does not change the answer
      const remove = server.core.events.on('document:create', () => {
        throw new Error('listener fails')
      })
      expect((await send('PUT', documentsPath(collection), { value: 3 })).status).toBe(200)
      remove()
      await sleep(50)

      expect(received.map(event => event.name)).toEqual(['server:started', 'user:login', 'document:create', 'document:update', 'document:delete', 'collection:clear', 'document:create'])
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const byName = (name: EventName) => received.find(event => event.name === name) as Record<string, any>
      expect(byName('user:login').user.userId).toBe(adminCredentials.user)
      expect(byName('document:create')).toMatchObject({ collectionName: collection, insertResponse: insert, user: { userId: adminCredentials.user } })
      expect(byName('document:update').oldValues).toEqual([{ _id: 'e1', value: 1 }])
      expect(byName('document:delete').oldValues).toEqual([{ _id: 'e1', value: 2 }])
      expect(received.every(event => typeof event.id === 'string' && event.eventDate instanceof Date)).toBe(true)
    }
    finally {
      await server.close()
    }
  })

  it('reads no old values without a listener', async () => {
    // the main server has no listeners: the routes work without them
    expect((await call(adminToken, 'PUT', documentsPath(`events_${suffix}_none`), { _id: 'x' })).status).toBe(200)
    expect((await call(adminToken, 'DELETE', documentsPath(`events_${suffix}_none`, '/x'))).body).toEqual({ wasAcknowledged: true, deletedCount: 1 })
  })
})
