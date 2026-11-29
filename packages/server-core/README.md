# @sfxcode/mongocamp-server-core

The MongoCamp REST API (`openapi/docs.yaml`) as a framework-neutral core: `createMongocampServer()` returns a web standard
`fetch(Request): Promise<Response>` handler. It is hosted by `apps/server` (Nitro 3, standalone) or embedded in a Nuxt
application.

```ts
import { createMongocampServer } from '@sfxcode/mongocamp-server-core'

const server = await createMongocampServer({
  connectionUri: 'mongodb://localhost:27017', // or the CONNECTION_* configurations
  config: { CONNECTION_DATABASE: 'mongocamp' }, // any configuration key, the env variables win
})
const response = await server.fetch(new Request('http://localhost/version'))
await server.close()
```

## Configuration

The keys are env variables (`CONNECTION_*`, `AUTH_*`, `CORS_*`, ...). Persistent keys live in `<AUTH_PREFIX>configuration` and can be
changed with `PATCH /system/configurations/{key}`; env and programmatic values win.

## Features

Optional parts that a host switches on with `server.use(...)`, in Nitro from a plugin on `mongocamp:ready`:

| Feature | Content |
| --- | --- |
| `requestLogging()` | every request is a document of `<AUTH_PREFIX>request_logging` |
| `metrics()` | `GET /system/monitoring/{runtime,system,mongodb,events,prometheus}` (404 while off); `METRICS_MONGODB_*` select the MongoDB metrics, `LOGGING_METRICS_MONGODB_*` write snapshots into `monitoring_*` every `LOGGING_METRICS_MONGODB_STEP` |

`REQUESTLOGGING_ENABLED` / `METRICS_ENABLED` still switch them on in the core with a deprecation warning (removed in 3.0); `featureSwitches:
false` turns that off. `apps/server` reads the two settings in its own Nitro plugin.

The category `runtime` holds the numbers of the Node runtime (`nodejs_*`).

## Logging

`logger` (`{ info, warn, error }`, default `console`) receives the messages of the server. `server.fetch(request, { log, requestId })`
adds the fields of the server under `mongocamp` to the wide event of the host (anything with `set(fields)`, e.g. evlog's request logger)
and uses the host's request id for `x-request-id` and the events. `apps/server` does both with `evlog/nitro/v3`; the Nuxt module passes
the event of `evlog/nuxt` when the application uses it.

## Extensions

In Nitro, extensions are Nitro 3 plugins: `connectHooks(server, nitroApp.hooks)` (done by `apps/server` and the Nuxt module) calls
`mongocamp:ready` with the started server and forwards every event as a hook `mongocamp:<event>`:

```ts
export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('mongocamp:ready', server => server.use(metrics()))
  nitroApp.hooks.hook('mongocamp:document:update', event => audit(event))
})
```

Expensive parts of an event are only read for hooks with a listener. Without Nitro, a host uses the server directly:

### Events

A typed event bus on [hookable](https://github.com/unjs/hookable), the hook system of Nitro and Nuxt. Listeners never change the answer
of a request; a failing listener is logged.

```ts
const server = await createMongocampServer({
  on: { 'server:started': () => console.log('ready') }, // listeners that must see the start
})
const remove = server.events.on('document:update', (event) => {
  console.log(event.user.userId, event.collectionName, event.updateResponse, event.oldValues)
})
```

Events: `server:started`, `http:requestStart`, `http:requestCompleted`, `config:update`, `user:*`, `role:*`, `database:drop`,
`collection:*`, `document:create|update|delete`, `bucket:*`, `file:*`, `job:*` (see `MongocampEvents` in `src/events/bus.ts`).
Expensive parts (the old values of documents, the user of a request) are only read when a listener is registered;
`server.events.observe()` sees every event without counting as listener.

### Jobs

Jobs are documents in `<AUTH_PREFIX>jobs`, managed with `/system/jobs`. Their `className` names a handler; cron expressions use the
syntax of [croner](https://croner.56k.guru) (`*/5 * * * * *`, `@daily`, `0 0 12 * * 5L`).

```ts
await createMongocampServer({
  jobs: {
    handlers: { 'my.app.ReportJob': async run => sendReport(run.startedAt) },
    enabled: true, // false: this instance does not run the jobs on their schedule (several instances of one application)
  },
})

// later, e.g. in a Nuxt application through useMongocampCore(): schedules the stored jobs of the class right away
const remove = server.registerJobHandler('my.app.CleanupJob', async run => cleanup(run.config))
```

`JOBS_ENABLED=false` (environment or `config`, never stored) switches the scheduler of an instance off as well, also for the standalone
server.

### Routes

Routes of the host go in front of the core: answer them yourself and give every other request to `server.fetch`. In Nitro 3 a route
file (`routes/api/report.get.ts`) or a middleware does that; the core never needs to know about it.

```ts
export default {
  async fetch(request: Request) {
    if (new URL(request.url).pathname === '/report') {
      return Response.json(await buildReport())
    }
    return (await mongocamp()).fetch(request)
  },
}
```

## Scripts

- `pnpm api-types` — types of the OpenAPI spec (`src/generated/openapi.ts`)
- `pnpm operations` — the table of operations for the request events (`src/generated/operations.ts`)
- `pnpm typecheck`, `pnpm test`
