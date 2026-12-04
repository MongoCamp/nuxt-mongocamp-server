import { declarationInfo, migrationStatusJson } from '@sfxcode/mongocamp-server-core'
import { defineHandler } from 'nitro'
import { devtoolsPage } from './devtools-page'
import { useMongocampCore } from './core'

/**
 * The MongoCamp tab of the Nuxt DevTools (2.10.0, development only): `/__mongocamp_devtools` answers the page, `…/snapshot` the declared
 * collections (behaviours, rules, views, sync results), the configuration (secrets masked, with its source), the jobs and the migrations, `…/events` the
 * events of the server as Server-Sent Events. Registered by the module only in `nuxt dev`, and answered only to requests to localhost.
 */

export const DevtoolsRoute = '/__mongocamp_devtools'

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function isLocal(request: Request): boolean {
  const host = request.headers.get('host') ?? new URL(request.url).host
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]!
  return localHosts.has(hostname)
}

async function snapshot() {
  const core = await useMongocampCore()
  const { collections, configurations, jobs, migrations, queue } = core.context
  return {
    collections: collections.all().map(entry => ({
      ...declarationInfo(entry, collections.referencesTo(core.context, entry)),
      fieldRules: (entry.fieldRules ?? []).map(rule => ({ path: rule.path, read: rule.read !== undefined, write: rule.write !== undefined })),
      validatorSync: entry.sync ?? null,
      indexSync: entry.indexSync ?? null,
      source: entry.definition.source ?? null,
    })),
    configuration: (await configurations.list()).map(({ key, value, source, isDefault, needsRestartForActivation }) => ({ key, value, source, isDefault, needsRestartForActivation })),
    jobs: jobs.list(),
    // 2.11.0: the migrations of server/mongocamp/migrations with their state
    migrations: migrations === undefined ? [] : (await migrations.status()).map(migrationStatusJson),
    // 3.1.0: the job queue — the number per state, the failed jobs (dead letter) and the latest ones
    queue: {
      counts: await queue.counts(),
      failed: (await queue.list({ state: 'failed' }, 0, 20)).jobs,
      latest: (await queue.list({}, 0, 20)).jobs,
    },
  }
}

async function events(request: Request): Promise<Response> {
  const core = await useMongocampCore()
  const encoder = new TextEncoder()
  let stop: (() => void) | undefined
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(': open\n\n'))
      stop = core.events.observe((name, payload) => {
        const fields = payload as { collectionName?: unknown, user?: { userId?: unknown } }
        const data = { at: new Date().toISOString(), name, collection: typeof fields.collectionName === 'string' ? fields.collectionName : null, user: typeof fields.user?.userId === 'string' ? fields.user.userId : null }
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
        }
        catch {
          stop?.()
        }
      })
      request.signal.addEventListener('abort', () => {
        stop?.()
        controller.close()
      })
    },
    cancel() {
      stop?.()
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } })
}

export default defineHandler(async (event) => {
  if (!isLocal(event.req)) {
    return new Response('the MongoCamp DevTools answer requests to localhost only', { status: 403 })
  }
  const path = new URL(event.req.url).pathname.slice(DevtoolsRoute.length)
  if (path === '/snapshot') {
    return Response.json(await snapshot())
  }
  if (path === '/events') {
    return events(event.req)
  }
  return new Response(devtoolsPage(DevtoolsRoute), { headers: { 'content-type': 'text/html; charset=utf-8' } })
})
