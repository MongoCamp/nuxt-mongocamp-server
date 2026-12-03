import type { H3 } from 'h3'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import type { MigrationStatus } from '../migrations/runner'
import { asObject, optionalString } from '../http/validate'
import { readOptionalJson } from '../http/input'

/** A status as the API answers it: the record without its `_id` (the id is the status's), times as ISO text. */
export function migrationStatusJson(status: MigrationStatus): Record<string, unknown> {
  const { record, ...rest } = status
  if (record === undefined) {
    return rest
  }
  const { _id, startedAt, finishedAt, ...fields } = record
  return {
    ...rest,
    record: { ...fields, startedAt: startedAt.toISOString(), ...(finishedAt !== undefined ? { finishedAt: finishedAt.toISOString() } : {}) },
  }
}

/**
 * The migrations (2.11.0), for administrators: `GET /system/migrations` (every defined and recorded one with its state) and
 * `POST /system/migrations/run` (applies the pending ones, up to `to`; holds the lock like the start). Without registered migrations the
 * list is empty and a run applies nothing.
 */
export function registerMigrationRoutes(app: H3, context: MongocampContext): void {
  const { auth } = context

  app.get('/system/migrations', async (event) => {
    await auth.requireAdmin(event.req)
    const statuses = context.migrations === undefined ? [] : await context.migrations.status()
    return jsonResponse(statuses.map(migrationStatusJson))
  })

  app.post('/system/migrations/run', async (event) => {
    await auth.requireAdmin(event.req)
    const body = await readOptionalJson(event)
    const to = body === undefined ? undefined : optionalString(asObject(body), 'to')
    const applied = context.migrations === undefined ? [] : await context.migrations.up(to !== undefined ? { to } : {})
    return jsonResponse({ applied })
  })
}
