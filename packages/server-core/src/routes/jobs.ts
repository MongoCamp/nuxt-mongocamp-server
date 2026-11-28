import type { H3 } from 'h3'
import type { Schemas } from '../api-types'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import { readJson } from '../http/body'
import { MongocampError } from '../http/errors'
import { asObject, requiredString } from '../http/validate'
import type { JobConfig } from '../jobs/scheduler'
import { DefaultJobGroup, DefaultJobPriority } from '../jobs/scheduler'
import { pathParam } from './params'

/** The body `JobConfig`; group, priority and description have the defaults of the Scala case class. */
export function readJobConfig(value: unknown): JobConfig {
  const body = asObject(value)
  const priority = body.priority ?? DefaultJobPriority
  if (typeof priority !== 'number' || !Number.isInteger(priority)) {
    throw MongocampError.decodeFailure('body', 'field priority')
  }
  const optional = (field: string, fallback: string) => (body[field] === undefined || body[field] === null ? fallback : requiredString(body, field))
  return {
    name: requiredString(body, 'name'),
    className: requiredString(body, 'className'),
    description: optional('description', ''),
    cronExpression: requiredString(body, 'cronExpression'),
    group: optional('group', DefaultJobGroup),
    priority,
  }
}

/** `JobRoutes.scala`: the jobs, all for administrators. */
export function registerJobRoutes(app: H3, context: MongocampContext): void {
  const { auth, jobs } = context
  const base = '/system/jobs'

  app.get(base, async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse(jobs.list())
  })

  app.get(`${base}/classes`, async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse(jobs.classes())
  })

  app.put(base, async (event) => {
    const user = await auth.requireAdmin(event.req)
    return jsonResponse(await jobs.add(readJobConfig(await readJson(event)), user.user))
  })

  app.patch(`${base}/:jobGroup/:jobName`, async (event) => {
    const user = await auth.requireAdmin(event.req)
    const config = readJobConfig(await readJson(event))
    return jsonResponse(await jobs.update(pathParam(event, 'jobGroup'), pathParam(event, 'jobName'), config, user.user))
  })

  app.delete(`${base}/:jobGroup/:jobName`, async (event) => {
    const user = await auth.requireAdmin(event.req)
    return jsonResponse({ value: await jobs.delete(pathParam(event, 'jobGroup'), pathParam(event, 'jobName'), user.user) } satisfies Schemas['JsonValue_Boolean'])
  })

  app.post(`${base}/:jobGroup/:jobName`, async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse({ value: jobs.execute(pathParam(event, 'jobGroup'), pathParam(event, 'jobName')) } satisfies Schemas['JsonValue_Boolean'])
  })
}
