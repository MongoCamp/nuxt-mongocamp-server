import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MongocampLogger } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer } from './setup/target'

// 2.1.0: the fields of the server in the wide event of the host (evlog) and the logger option

describe.runIf(isInProcess())('wide event of a request', () => {
  let server: ExtraServer
  let token: string
  const collection = `wide_${randomBytes(3).toString('hex')}`

  /** A request through `fetch` with a log that collects what the server sets. */
  async function fetchWithLog(path: string, init: RequestInit = {}) {
    const sets: Array<Record<string, unknown>> = []
    const response = await server.core.fetch(new Request(`http://localhost${path}`, init), { log: { set: fields => sets.push(fields) } })
    return { response, sets }
  }

  beforeAll(async () => {
    server = await startExtraServer({})
    token = await loginToken(adminCredentials, server.baseUrl)
    await server.core.fetch(new Request(`http://localhost/mongodb/collections/${collection}/documents/many/insert`, {
      method: 'PUT',
      headers: { ...bearer(token), 'content-type': 'application/json' },
      body: JSON.stringify([{ n: 1 }, { n: 2 }, { n: 3 }]),
    }))
  })

  afterAll(async () => {
    await server.core.fetch(new Request(`http://localhost/mongodb/collections/${collection}`, { method: 'DELETE', headers: bearer(token) }))
    await server.close()
  })

  it('adds operation, user, collection and rows of a list', async () => {
    const { response, sets } = await fetchWithLog(`/mongodb/collections/${collection}/documents?rowsPerPage=2`, { headers: bearer(token) })
    expect(response.status).toBe(200)
    expect(sets).toHaveLength(1)
    expect(sets[0]!.mongocamp).toEqual({
      requestId: response.headers.get('x-request-id'),
      operation: 'listDocuments',
      controller: expect.any(String),
      user: adminCredentials.user,
      collection,
      rows: 3,
    })
  })

  it('adds the error code and message of an error answer, without a user for missing credentials', async () => {
    const { response, sets } = await fetchWithLog(`/mongodb/collections/${collection}/documents`)
    expect(response.status).toBe(401)
    const fields = sets[0]!.mongocamp as Record<string, unknown>
    expect(fields).toMatchObject({ operation: 'listDocuments', collection, errorCode: response.headers.get('x-error-code'), errorMessage: response.headers.get('x-error-message') })
    expect(fields.user).toBeUndefined()
  })

  it('names buckets and databases, and never breaks the answer for a log that refuses the fields', async () => {
    const bucket = await fetchWithLog('/mongodb/buckets/images', { headers: bearer(token) })
    expect((bucket.sets[0]!.mongocamp as Record<string, unknown>).bucket).toBe('images')
    const database = await fetchWithLog('/mongodb/databases/geodata%20x/collections', { headers: bearer(token) })
    expect((database.sets[0]!.mongocamp as Record<string, unknown>).database).toBe('geodata x')

    const refused = await server.core.fetch(new Request('http://localhost/version'), { log: { set: () => {
      throw new Error('already emitted')
    } } })
    expect(refused.status).toBe(200)
  })
})

describe.runIf(isInProcess())('logger option', () => {
  it('writes the 5xx errors and failed jobs to the given logger instead of the console', async () => {
    const lines: Array<{ level: string, message: string }> = []
    const logger: MongocampLogger = {
      info: message => lines.push({ level: 'info', message }),
      warn: message => lines.push({ level: 'warn', message }),
      error: message => lines.push({ level: 'error', message }),
    }
    const className = 'dev.mongocamp.server.test.Failing'
    const server = await startExtraServer({}, { logger, jobs: { enabled: false, refresh: false, handlers: { [className]: () => {
      throw new Error('broken')
    } } } })
    try {
      const token = await loginToken(adminCredentials, server.baseUrl)
      const headers = { ...bearer(token), 'content-type': 'application/json' }
      const job = { name: 'Failing', className, description: '', cronExpression: '0 0 1 1 *', group: `Failing_${randomBytes(3).toString('hex')}`, priority: 1 }
      await server.core.fetch(new Request('http://localhost/system/jobs', { method: 'PUT', headers, body: JSON.stringify(job) }))
      await server.core.fetch(new Request(`http://localhost/system/jobs/${job.group}/${job.name}`, { method: 'POST', headers }))
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(lines).toContainEqual({ level: 'error', message: `job Failing in group ${job.group} failed` })
      await server.core.fetch(new Request(`http://localhost/system/jobs/${job.group}/${job.name}`, { method: 'DELETE', headers }))
    }
    finally {
      await server.close()
    }
  })
})
