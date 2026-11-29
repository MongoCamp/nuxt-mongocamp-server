# Request Logging & Metrics

Three things, from modern to compatible:

- **Wide events with [evlog](https://www.evlog.dev)**: one structured event per request, with the fields of the server. The standalone server always has it, and Nuxt apps opt in.
- **Request logging** into the database, in the format of the Scala plugin (`REQUESTLOGGING_ENABLED`)
- **Metrics** for Prometheus (`METRICS_ENABLED`)

## Wide events (evlog)

Every request becomes **one** structured event. evlog writes the HTTP part (method, path, status, duration), and the server adds its own fields under `mongocamp`:

```json
{
  "level": "info",
  "service": "mongocamp-nitro-server",
  "method": "GET",
  "path": "/mongodb/collections/books/documents",
  "status": 200,
  "durationMs": 13,
  "requestId": "1aa6180c-00eb-4fe1-9018-ef865cea85f9",
  "mongocamp": {
    "requestId": "1aa6180c-00eb-4fe1-9018-ef865cea85f9",
    "operation": "listDocuments",
    "controller": "Document",
    "user": "admin",
    "collection": "books",
    "rows": 120
  }
}
```

| Field | Content |
| --- | --- |
| `operation`, `controller` | operationId and group of the [REST API](/api/) (`NOT_SET` for unknown routes) |
| `user` | the user the request was authenticated as (missing for public routes and invalid credentials) |
| `collection`, `bucket`, `database` | the resource in the path |
| `rows` | all matching rows of a paged list |
| `errorCode`, `errorMessage` | `x-error-code` and `x-error-message` of an error answer |

The request id is shared: the event, the `x-request-id` header and the [events](/extensions/events) of the server use the same one.

### Standalone server

The image ships with evlog. It writes JSON lines to stdout in production (`NODE_ENV=production`, the default of the image) and a readable format in development. Nothing needs to be configured. To send the events somewhere else, use one of [evlog's drains](https://www.evlog.dev/integrate/adapters/overview) (OTLP, Loki, Datadog, Sentry, Axiom, files, ...). Drains need a host of your own, see below.

### Nuxt app

Add evlog to your application. The embedded API picks it up automatically:

```bash
pnpm add evlog
```

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@sfxcode/nuxt-mongocamp-server', 'evlog/nuxt'],
  mongocamp: { server: { enabled: true } },
})
```

Requests to `/api/mongocamp-server/**` then carry the `mongocamp` fields in the app's own events, next to whatever your routes add with `useLogger(event).set(...)`. Without `evlog/nuxt` nothing changes, because the module does not depend on evlog. Calls of the [server composables](/guide/server-composables) are answered in-process without an HTTP request, so they appear in the event of the request that made them.

### Own host

The core takes the event of the request and its id as options of `fetch`, and a `logger` for its own messages (start, failed jobs, 5xx errors). Anything with `set(fields)` works as the event, and anything with `info`, `warn` and `error` works as the logger:

```ts
import { createMongocampServer } from '@sfxcode/mongocamp-server-core'
import { createRequestLogger, initLogger, log } from 'evlog'

initLogger({ env: { service: 'my-api' } })

const server = await createMongocampServer({
  logger: {
    info: message => log.info('mongocamp', message),
    warn: message => log.warn('mongocamp', message),
    error: (message, error) => log.error({ action: 'mongocamp', message, error: String(error) }),
  },
})

export default {
  async fetch(request: Request) {
    const requestLog = createRequestLogger({ method: request.method, path: new URL(request.url).pathname })
    const response = await server.fetch(request, { log: requestLog })
    requestLog.emit({ status: response.status })
    return response
  },
}
```

`apps/server/server.ts` is the complete example on Nitro 3 with `evlog/nitro/v3`. Without `logger` the core writes to `console`.

## Request logging

Off by default; a restart is needed after a change.

```bash
REQUESTLOGGING_ENABLED=true
```

Every request is written as a document into `<AUTH_PREFIX>request_logging` (`mc_request_logging`), in the same shape as the Scala plugin. A database where the plugin was active keeps logging, because the stored setting applies.

For your own log format, listen to `http:requestCompleted` instead (see [Events](/extensions/events)).

## Metrics

Off by default; a restart is needed after a change.

```bash
METRICS_ENABLED=true
```

| Route | Content |
| --- | --- |
| `GET /system/monitoring/jvm` | Node.js runtime metrics (`nodejs_*`). The name is kept from the JVM era |
| `GET /system/monitoring/system` | process and host metrics |
| `GET /system/monitoring/mongodb` | MongoDB metrics selected by `METRICS_MONGODB_*` |
| `GET /system/monitoring/events` | counters of the events |
| `GET /system/monitoring/prometheus` | everything in Prometheus text format |

All routes need an administrator. To let Prometheus scrape them, give it a user with an API key:

```yaml
scrape_configs:
  - job_name: mongocamp
    metrics_path: /system/monitoring/prometheus
    static_configs:
      - targets: ['mongocamp:8080']
    http_headers:
      X-AUTH-APIKEY:
        values: ['<api key of an admin user>']
```

### MongoDB metrics

Select the groups with `METRICS_MONGODB_DATABASE`, `_COLLECTIONS` (a list of names), `_CONNECTIONS`, `_NETWORK`, `_OPERATION`, `_SERVER`, `_COMMAND` and `_CONNECTIONPOOL`.

### Snapshots in the database

`LOGGING_METRICS_MONGODB_JVM`, `_SYSTEM`, `_MONGO` and `_EVENT` write a snapshot of their category into `monitoring_*` collections every `LOGGING_METRICS_MONGODB_STEP` (default 60 minutes).
