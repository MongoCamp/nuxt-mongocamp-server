import type { H3 } from 'h3'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'

/**
 * Health endpoints (2.11.0) for orchestrators, without authentication and without data:
 *
 * - `GET /health/live`: the process answers (200; 503 only while the server shuts down).
 * - `GET /health/ready`: MongoDB answers a ping, the migrations are applied, the server is not shutting down — 200, else 503 with the
 *   names of the failing checks. An administrator (credentials sent) also gets the messages.
 */

export interface HealthCheck {
  name: string
  ok: boolean
  message?: string
}

export interface HealthAnswer {
  status: 'ok' | 'fail'
  checks: HealthCheck[]
}

/** How long the ping of MongoDB may take. */
export const PingTimeoutMs = 2000

async function ping(context: MongocampContext): Promise<HealthCheck> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      context.database.db().command({ ping: 1 }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer within ${PingTimeoutMs} ms`)), PingTimeoutMs)
      }),
    ])
    return { name: 'mongodb', ok: true }
  }
  catch (error) {
    return { name: 'mongodb', ok: false, message: error instanceof Error ? error.message : String(error) }
  }
  finally {
    clearTimeout(timer)
  }
}

/** The checks of the readiness. */
export async function readiness(context: MongocampContext): Promise<HealthAnswer> {
  const checks: HealthCheck[] = [
    await ping(context),
    context.migrations === undefined || context.migrations.done
      ? { name: 'migrations', ok: true }
      : { name: 'migrations', ok: false, message: 'migrations are pending or running' },
    context.lifecycle.shuttingDown ? { name: 'shutdown', ok: false, message: 'the server is shutting down' } : { name: 'shutdown', ok: true },
  ]
  return { status: checks.every(check => check.ok) ? 'ok' : 'fail', checks }
}

export function registerHealthRoutes(app: H3, context: MongocampContext): void {
  const answer = async (request: Request, health: HealthAnswer): Promise<Response> => {
    // the messages for administrators only: a load balancer needs no details
    const admin = await context.auth.authenticate(request).then(user => user.isAdmin, () => false)
    const checks = admin ? health.checks : health.checks.map(({ name, ok }) => ({ name, ok }))
    return jsonResponse({ status: health.status, checks } satisfies HealthAnswer, { status: health.status === 'ok' ? 200 : 503, headers: { 'cache-control': 'no-store' } })
  }

  app.get('/health/live', event => answer(event.req, context.lifecycle.shuttingDown
    ? { status: 'fail', checks: [{ name: 'shutdown', ok: false, message: 'the server is shutting down' }] }
    : { status: 'ok', checks: [] }))

  app.get('/health/ready', async event => answer(event.req, await readiness(context)))
}
