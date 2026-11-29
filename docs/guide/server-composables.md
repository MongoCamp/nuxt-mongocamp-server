# Server Composables

These are auto-imported in the server code of your application (`server/api`, `server/routes`, `server/plugins`, ...).

## `useMongocampApi(event, token?)`

The generated client for server code. It authenticates with the module's `apiKey`. Without a key, it uses `token` (e.g. the token of the current request):

```ts
// server/api/mongocamp/users.ts
import { defineHandler } from 'nitro'

export default defineHandler((event) => {
  const { adminApi } = useMongocampApi(event)
  return adminApi.listUsers()
})
```

With the embedded server the calls are answered **in-process** by the core, so no HTTP request leaves the process. With an external server they go to `url`.

## `useMongocampServerApi(url, key?, token?)`

The lower-level factory when you need another URL or credential:

```ts
const { documentApi } = useMongocampServerApi('https://mongocamp.example.com', process.env.OTHER_API_KEY)
```

## `useMongocampCore()`

Only with `server.enabled`. Resolves to the embedded server instance (`MongocampServer` of `@sfxcode/mongocamp-server-core`):

```ts
interface MongocampServer {
  fetch: (request: Request) => Promise<Response> // the whole API
  events: EventBus // typed events, see Extensions → Events
  context: MongocampContext // configuration, database, auth holder, scheduler
  registerJobHandler: (className: string, handler: JobHandler) => () => void // see Extensions → Jobs
  use: (feature: MongocampFeature) => Promise<void> // requestLogging(), metrics()
  routes: () => string[]
  close: () => Promise<void>
}
```

Use it in server routes and utilities. For startup work and [events](/extensions/events), write a Nitro plugin on the `mongocamp:*` hooks instead; it gets the same server on `mongocamp:ready`:

```ts
// server/plugins/seed-admin.ts
import { definePlugin } from 'nitro'

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('mongocamp:ready', async (server) => {
    const holder = server.context.auth.mongoHolder // undefined with AUTH_HANDLER=static
    if (holder && !(await holder.findUserOption('ops'))) {
      await holder.addUser({ userId: 'ops', password: process.env.OPS_PASSWORD!, apiKey: null, roles: ['adminRole'] })
    }
  })
  nitroApp.hooks.hook('mongocamp:document:delete', (event) => {
    console.info(event.user.userId, event.collectionName, event.oldValues)
  })
})
```

`context` gives direct access when the REST API is not enough (configuration, database, auth holder, scheduler).

::: warning
`useMongocampCore()` rejects when the embedded server is not enabled. The server is created once per Nitro instance, on the first call or request, and closed when Nitro stops.
:::
