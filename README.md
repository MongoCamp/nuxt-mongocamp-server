# Nuxt Mongocamp Module

Nuxt module wrapping a generated OpenAPI client for [MongoCamp](https://mongocamp.io), with composables for browser-session auth and server-side API-key/bearer auth.

📖 **Documentation: [mongocamp.github.io/nuxt-mongocamp-server](https://mongocamp.github.io/nuxt-mongocamp-server/)**

## MongoCamp Server

The module works in two modes:

- **Embedded server** (`server.enabled`): the MongoCamp API runs inside the Nitro of your application (`@sfxcode/mongocamp-server-core`). No second application is needed.
- **External server**: the module is a client for a running server at `url`.

The module runs on **Nitro 3 / h3 2**. Nuxt 4.7 builds with Nitro 3 (`@nuxt/nitro-v3-server`) when the application declares `nitro`:

```bash
pnpm add @sfxcode/nuxt-mongocamp-server nitro
```

In external mode, this module is a client for a MongoCamp server: the [standalone server](#standalone-server) of this repository or another application that embeds it. It provides authentication, user/role management, and collection, document, index and file APIs. The OpenAPI client in this module is generated from the server's OpenAPI spec (`openapi/docs.yaml`), so module and server should have the same version.

## Nuxt UI MongoCamp

[nuxt-ui-mongocamp](https://github.com/sfxcode/nuxt-ui-mongocamp) is a companion project built on [Nuxt UI](https://ui.nuxt.com) that provides a user interface for MongoCamp. See its repository for setup and usage.

## Setup

### Embedded server

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@sfxcode/nuxt-mongocamp-server'],
  mongocamp: {
    server: {
      enabled: true,
      // prefix: '/api/mongocamp-server', the url of the clients defaults to it
      config: { CONNECTION_DATABASE: 'mongocamp' },
      // requestLogging: true, metrics: true,
    },
    refreshToken: true,
  },
})
```

The connection and every other setting are environment variables (all of them in the [configuration reference](https://mongocamp.github.io/nuxt-mongocamp-server/server/configuration)):

| Env | Default | Description |
| --- | --- | --- |
| `CONNECTION_HOST`, `CONNECTION_PORT` | `localhost`, `27017` | MongoDB server (or `NUXT_MONGOCAMP_SERVER_CONNECTION_URI` for a full connection string) |
| `CONNECTION_DATABASE` | `mongocamp` | default database |
| `CONNECTION_USERNAME`, `CONNECTION_PASSWORD`, `CONNECTION_AUTHDB` | —, —, `admin` | credentials of the database user |
| `AUTH_HANDLER` | `mongo` | users and roles in `mc_users` / `mc_roles` (`static`: `AUTH_USERS`, `AUTH_ROLES`) |
| `AUTH_SECRET` | random, stored | secret of the tokens (stored in `mc_configuration`, shared by all instances) |
| `AUTH_EXPIRING_DURATION` | `6h` | lifetime of a token |
| `JOBS_ENABLED` | `true` | `false`: this instance does not run the jobs on their schedule (several instances) |

At the first start the user `admin` is created with a random password that is printed to the log.

Extensions are Nitro 3 plugins: every event of the server is a Nitro hook `mongocamp:<event>`, and `mongocamp:ready` hands over the
started server (features, job handlers, direct access). In server routes `useMongocampCore()` gives the same server.

```ts
// server/plugins/audit.ts
import { definePlugin } from 'nitro'

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('mongocamp:ready', server => server.registerJobHandler('my.app.ReportJob', sendReport))
  nitroApp.hooks.hook('mongocamp:document:delete', event => console.info(event.user.userId, event.collectionName, event.oldValues))
})
```

Before-hooks (`mongocamp:document:beforeInsert`, `…:beforeReplace`, `…:beforeUpdate`, `…:beforeDelete`) are awaited and can change a
write or refuse it by throwing a `MongocampError`.

### Typed collections

A file in `server/mongocamp/` declares a collection with any Standard Schema library (Zod 4, Valibot, ArkType). The schema types the
documents on the client, validates the documents written through the API and becomes the `$jsonSchema` validator of the collection in
MongoDB ([docs](https://mongocamp.github.io/nuxt-mongocamp-server/server/declared-collections)):

```ts
// server/mongocamp/orders.ts
import { z } from 'zod'

export default defineMongocampCollection({
  name: 'orders',
  schema: z.object({ customer: z.string().min(1), qty: z.int().min(1).default(1), createdAt: z.date() }),
  validation: 'error', // 'warn' (default) logs invalid documents and writes them, 'off' does nothing
})
```

```ts
// in a component: typed, decoded documents; invalid writes throw with the fields in `issues`
const orders = useMongocampCollection('orders')
const open = await orders.find({ filter: 'qty:[2 TO *]' }) // { customer: string, qty: number, createdAt: Date }[]
await orders.insert({ customer: 'Ada', createdAt: new Date() })
```

Since 2.3 a declaration also switches behaviours on, one flag each — what Mongoose users know from `{ timestamps: true }`, `__v` and
plugins, plus per-document ownership and live data in the browser ([behaviours](https://mongocamp.github.io/nuxt-mongocamp-server/server/declared-collections#behaviours),
[coming from Mongoose](https://mongocamp.github.io/nuxt-mongocamp-server/guide/coming-from-mongoose)):

```ts
export default defineMongocampCollection({
  name: 'orders',
  schema,
  timestamps: true, // createdAt, updatedAt (optionally createdBy, updatedBy, nested paths)
  owner: true, // only the creator writes; reads 'own', 'all' or a function; others get 404
  softDelete: true, // deletedAt, hidden everywhere, restore, withDeleted, purge
  versioned: true, // an outdated write answers 409 with the stored document
  audit: true, // before/after of every write, history(id)
})
```

```ts
// a live list: changes of other users appear (replica set: Server-Sent Events, else polling)
const { documents, status } = useMongocampLive('orders', { filter: 'status:open' })
```

Since 2.4 the declaration also holds the indexes and the references to other collections — Mongoose's `index` and `populate`
([indexes](https://mongocamp.github.io/nuxt-mongocamp-server/server/declared-collections#indexes),
[relations](https://mongocamp.github.io/nuxt-mongocamp-server/server/declared-collections#relations)):

```ts
export default defineMongocampCollection({
  name: 'orders',
  schema,
  indexes: ['status', ['customerId', '-createdAt'], { fields: { number: 1 }, unique: true }], // created at the start
  refs: { customerId: 'customers' },
})
```

```ts
const list = await useMongocampCollection('orders').find({ expand: ['customerId'] }) // customerId: Customer | null, read with your rights

// server/api/orders.post.ts: the same rules as the API, for the caller of the request
const orders = useMongocampServerCollection('orders', { user: event })
await orders.insert({ customerId, total: 12.5 })
```

**Upgrading** from an older MongoCamp server or a 1.x version of this module: see the migration guides ([`docs/migration/to-2.0.md`](docs/migration/to-2.0.md), [`docs/migration/from-scala.md`](docs/migration/from-scala.md)).

### Standalone server

`apps/server` is the same server without Nuxt (Nitro 3), configured only by env and listening on `SERVER_INTERFACE:SERVER_PORT`
(default `0.0.0.0:8080`):

```bash
docker build -f apps/server/Dockerfile -t mongocamp-nitro-server .
docker run -p 8080:8080 -e CONNECTION_HOST=host.docker.internal mongocamp-nitro-server
```

Every request is one JSON line on stdout ([evlog](https://www.evlog.dev) wide events with the fields of the server under `mongocamp`); a Nuxt application that uses `evlog/nuxt` gets the same fields for the embedded API.

`REQUESTLOGGING_ENABLED` and `METRICS_ENABLED` switch request logging and metrics on (a Nitro plugin of the app, `apps/server/plugins/features.ts`).

The image (distroless Node 24, about 214 MB, the server itself 3 MB) stops cleanly on `docker stop` (SIGTERM) and on `DELETE /system`.

The spec is served at `/docs/docs.yaml` (`DOCS_OPENAPI`, default on) and an API reference UI at `/docs` (`DOCS_SWAGGER`).

### External server

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@sfxcode/nuxt-mongocamp-server'],
  mongocamp: {
    url: process.env.MONGOCAMP_URL,
    apiKey: process.env.MONGOCAMP_API_KEY, // optional, used by server composables
    refreshToken: true,
    tokenRefreshInterval: 60000,
  },
})
```

### Module options

| Option                  | Type      | Default | Description                                                                                   |
| ------------------------| --------- | ------- | ----------------------------------------------------------------------------------------------|
| `url`                   | `string`  | —       | Base URL of the MongoCamp server. Required without the embedded server, which it defaults to.  |
| `server.enabled`        | `boolean` | `false` | Runs the MongoCamp API inside this application.                                                |
| `server.prefix`         | `string`  | `/api/mongocamp-server` | Path of the embedded API.                                                      |
| `server.connectionUri`  | `string`  | —       | MongoDB connection string; better by env `NUXT_MONGOCAMP_SERVER_CONNECTION_URI`.                |
| `server.config`         | `object`  | `{}`    | Settings by key (`CONNECTION_DATABASE`, ...); the env variables win.                           |
| `server.jobs`           | `boolean` | `true`  | Runs the jobs (token cleanup, ...) on their schedule in this instance.                          |
| `server.requestLogging` | `boolean` | `false` | Writes every request as a document of `mc_request_logging`.                                     |
| `server.metrics`        | `boolean` | `false` | Serves `/system/monitoring/*` (also Prometheus text) and writes the metric snapshots.           |
| `server.collectionsDir` | `string`  | `mongocamp` | Directory of the declared collections in `server/` (app and layers). With an external server: types only, when set. |
| `apiKey`                | `string`  | —       | Optional. Stored server-side only; picked up automatically by `useMongocampApi(event)`.        |
| `paginationSize`        | `number`  | `500`   | Default rows per page for search/list composables. Values below 10 fall back to the default.   |
| `refreshToken`          | `boolean` | `false` | Whether the client auto-refreshes the session token on an interval after login.                |
| `tokenRefreshInterval`  | `number`  | `5000`  | Refresh interval in ms. Values below 5000 fall back to the default.                             |
| `sessionMaxAge`         | `number`  | `2592000` (30 days) | Max age in seconds of the `mongocamp-session` cookie. Values <= 0 fall back to the default.  |

A missing `url` throws during `nuxi dev`/`nuxi build`/`nuxi generate` (not during `nuxi prepare`, so IDE/type-stub generation still works without a configured backend).

### Client composables (`src/runtime/composables`)

| Composable                          | Purpose                                                                 |
| ------------------------------------| ------------------------------------------------------------------------|
| `useMongocampApi()`                 | Builds all 11 generated API clients, authenticated with the browser session token. A `401` response from any of them clears the local session automatically. |
| `useMongocampAuth()`                | Login/logout, `isLoggedIn`, `userRoles`/`userGrants`, and token-refresh lifecycle. |
| `useMongocampStorage()`             | The session cookie (`{ token, profile }`) backing auth state; SSR-safe.  |
| `useMongocampUser()`                | Reactive current user profile, derived from `useMongocampStorage()` (read-only). |
| `useMongocampUrl()`                 | The configured base URL.                                                |
| `useMongocampSearch()`              | `find`/`findAll`/`findByField` document search helpers. `find(..., filterCaseInsensitive)` makes wildcards of the filter ignore the case (case-sensitive by default). |
| `usePaginatedFind(collection, opts)`| Reactive pagination wrapper (`page`, `documents`, `pending`, `error`, `nextPage`/`previousPage`/`goToPage`); `opts.filterCaseInsensitive` as for `find`. |
| `useMongocampCollection(name)`      | Typed and decoded documents of a declared collection (or `<T>(name)` for any other): `find`, `findPage`, `findById`, `insert`, `replace`, `update`, `remove`, `restore`, `history`, `isMine`, `paginated()`; `expand` of references (typed); versions sent automatically, errors with `status`, `issues`, `isConflict`, `current`. |
| `useMongocampLive(name, opts)`      | A live list kept in sync with the server (Server-Sent Events on change streams, polling without a replica set). |
| `useMongocampApiCollection(name)`   | Per-collection insert/update/delete/aggregate/schema helpers, `suggestValidator()`. |
| `useMongocampApiCollections()`      | List collections/databases, database info.                             |
| `useMongocampApiFiles()`            | Bucket and file upload/download/list helpers.                          |
| `useMongocampApiJobs()`             | List/register/update/execute/delete scheduled jobs.                    |
| `useMongocampApiAdmin()`            | User and role management.                                               |

### Documents as Extended JSON

The server returns documents as relaxed MongoDB Extended JSON: `{"_id": {"$oid": "…"}, "when": {"$date": "…"}}`. Send `extendedJson: 'plain'` for plain JSON (ids and dates as strings). Auto-imported helpers:

| Helper                     | Purpose                                                                                                 |
| ---------------------------| --------------------------------------------------------------------------------------------------------|
| `documentId(docOrId)`      | The id as text (hex string of an ObjectId, the value of any other id).                                  |
| `fromExtendedJson(doc)`    | Typed values: `ObjectId`, `Date`, `Decimal128`, …; integers beyond 2^53 as `bigint`.                    |
| `toExtendedJson(doc)`      | Typed values back for an insert/update body; keeps texts that look like dates as texts.                 |

### Server composables (`src/runtime/server/composables`)

| Composable                                    | Purpose                                                                          |
| -----------------------------------------------| -----------------------------------------------------------------------------------|
| `useMongocampApi(event, token?)`               | Builds authenticated API clients using the module's `apiKey`, or the given `token` as a fallback. With the embedded server the calls are answered in-process. |
| `useMongocampCore()`                           | The embedded server (`server.enabled` only) in server routes; plugins get it on the hook `mongocamp:ready`. |
| `useMongocampServerApi(url, key?, token?)`     | Lower-level factory when you need to authenticate against a different URL/credential explicitly. |
| `useMongocampServerCollection(name, { user })` | Typed documents of a collection in server code with the rules of the API (grants, scope, validation, behaviours, events) for the event's caller, a user id or `'system'` (2.4, embedded server). |

```ts
// server/api/mongocamp/users.ts
import { defineHandler } from 'nitro'

export default defineHandler((event) => {
  const { adminApi } = useMongocampApi(event)
  return adminApi.listUsers()
})
```

## Development

### Setup

Install node:

**Latest node LTS version required (24)**
Use node manager like **nvm** to install.

Install pnpm:
[https://pnpm.io/installation](https://pnpm.io/installation)

Install dependencies:

```
pnpm install
```

### Environment

Create .env file in playground with your MongoCamp Parameter for client authentication and API access.

```
MONGOCAMP_URL=
MONGOCAMP_ADMIN_USER=
MONGOCAMP_ADMIN_PASSWORD=
NITRO_MONGOCAMP_API_KEY=
```

### Run

- Run `pnpm dev:prepare` to generate type stubs.
- Use `pnpm dev` to start [playground](./playground) in development mode.


