# Nuxt Mongocamp Module

Nuxt module wrapping a generated OpenAPI client for [MongoCamp](https://mongocamp.io), with composables for browser-session auth and server-side API-key/bearer auth.

📖 **Documentation: [mongocamp.github.io/nuxt-mongocamp-server](https://mongocamp.github.io/nuxt-mongocamp-server/)**

## MongoCamp Server

The module works in two modes:

- **Embedded server** (`server.enabled`): the MongoCamp API runs inside the Nitro of your application (`@sfxcode/mongocamp-server-core`, a TypeScript replacement of the Scala server with the same OpenAPI contract). No second application is needed.
- **External server**: the module is a client for a running server at `url`.

The module runs on **Nitro 3 / h3 2**. Nuxt 4.7 builds with Nitro 3 (`@nuxt/nitro-v3-server`) when the application declares `nitro`:

```bash
pnpm add @sfxcode/nuxt-mongocamp-server nitro
```

In external mode, this module is a client for [MongoCamp Server](https://github.com/MongoCamp/mongocamp-server), a REST API server for MongoDB that provides authentication, user/role management, and collection, document and index APIs. The OpenAPI client in this module is generated from the server's OpenAPI spec, so the module version should match a compatible server version. See the [server repository](https://github.com/MongoCamp/mongocamp-server) for installation, configuration and API documentation.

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
    },
    refreshToken: true,
  },
})
```

The connection and every other setting use the env variables of the Scala server, so existing deployments keep their environment:

| Env | Default | Description |
| --- | --- | --- |
| `CONNECTION_HOST`, `CONNECTION_PORT` | `localhost`, `27017` | MongoDB server (or `NUXT_MONGOCAMP_SERVER_CONNECTION_URI` for a full connection string) |
| `CONNECTION_DATABASE` | `mongocamp` | default database |
| `CONNECTION_USERNAME`, `CONNECTION_PASSWORD`, `CONNECTION_AUTHDB` | —, —, `admin` | credentials of the database user |
| `AUTH_HANDLER` | `mongo` | users and roles in `mc_users` / `mc_roles` (`static`: `AUTH_USERS`, `AUTH_ROLES`) |
| `AUTH_SECRET` | random, stored | secret of the tokens (stored in `mc_configuration`, shared by all instances) |
| `AUTH_EXPIRING_DURATION` | `6h` | lifetime of a token |
| `REQUESTLOGGING_ENABLED`, `METRICS_ENABLED` | `false` | request log and metrics (the former plugins) |
| `JOBS_ENABLED` | `true` | `false`: this instance does not run the jobs on their schedule (several instances) |

At the first start the user `admin` is created with a random password that is printed to the log (like the Scala server). Further settings
and the extension points (events, job handlers registered with `core.registerJobHandler(...)`) are described in [`packages/server-core/README.md`](packages/server-core/README.md). In
server code `useMongocampCore()` gives the embedded server, e.g. to listen to its events:

```ts
// server/plugins/audit.ts
import { definePlugin } from 'nitro'

export default definePlugin(async () => {
  const core = await useMongocampCore()
  core.events.on('document:delete', event => console.info(event.user.userId, event.collectionName, event.oldValues))
})
```

**Migration to 2.0** (from 1.x or from the Scala server): every change and the checklist are in [`docs/migration/to-2.0.md`](docs/migration/to-2.0.md) — documents as Extended JSON, Lucene rules, 404 for missing resources, salted passwords, one start with `MIGRATION_DROP_SCALA_LEFTOVERS=true` on a database of the Scala server.

**Migration from the Scala server** (details and all differences: [`docs/migration/from-scala.md`](docs/migration/from-scala.md)): point the embedded server at the same database (the same `CONNECTION_*` and `AUTH_PREFIX`); users,
roles, tokens, the token secret and the stored configurations keep working. Jobs are read from `mc_jobs` with cron expressions in the
syntax of [croner](https://croner.56k.guru) (`*/5` instead of `0/5`); the Quartz tables `mc_jobs_*` are not read.

### Standalone server

`apps/server` is the same server without Nuxt (Nitro 3), configured only by env and listening on `SERVER_INTERFACE:SERVER_PORT`
(default `0.0.0.0:8080`) like the Scala image:

```bash
docker build -f apps/server/Dockerfile -t mongocamp-nitro-server .
docker run -p 8080:8080 -e CONNECTION_HOST=host.docker.internal mongocamp-nitro-server
```

Every request is one JSON line on stdout ([evlog](https://www.evlog.dev) wide events with the fields of the server under `mongocamp`); a Nuxt application that uses `evlog/nuxt` gets the same fields for the embedded API.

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
| `useMongocampSearch()`              | `find`/`findAll`/`findByField` document search helpers. `find(..., filterCaseInsensitive)` makes wildcards of the filter ignore the case (case-sensitive by default since 2.0.0). |
| `usePaginatedFind(collection, opts)`| Reactive pagination wrapper (`page`, `documents`, `pending`, `error`, `nextPage`/`previousPage`/`goToPage`); `opts.filterCaseInsensitive` as for `find`. |
| `useMongocampApiCollection(name)`   | Per-collection insert/update/delete/aggregate/schema helpers.           |
| `useMongocampApiCollections()`      | List collections/databases, database info.                             |
| `useMongocampApiFiles()`            | Bucket and file upload/download/list helpers.                          |
| `useMongocampApiJobs()`             | List/register/update/execute/delete scheduled jobs.                    |
| `useMongocampApiAdmin()`            | User and role management.                                               |

### Documents as Extended JSON

Since 2.0.0 the server returns documents as relaxed MongoDB Extended JSON: `{"_id": {"$oid": "…"}, "when": {"$date": "…"}}`. Send `extendedJson: 'plain'` for the 1.x format (ids and dates as strings). Auto-imported helpers:

| Helper                     | Purpose                                                                                                 |
| ---------------------------| --------------------------------------------------------------------------------------------------------|
| `documentId(docOrId)`      | The id as text (hex string of an ObjectId, the value of any other id).                                  |
| `fromExtendedJson(doc)`    | Typed values: `ObjectId`, `Date`, `Decimal128`, …; integers beyond 2^53 as `bigint`.                    |
| `toExtendedJson(doc)`      | Typed values back for an insert/update body; keeps texts that look like dates as texts.                 |

### Server composables (`src/runtime/server/composables`)

| Composable                                    | Purpose                                                                          |
| -----------------------------------------------| -----------------------------------------------------------------------------------|
| `useMongocampApi(event, token?)`               | Builds authenticated API clients using the module's `apiKey`, or the given `token` as a fallback. With the embedded server the calls are answered in-process. |
| `useMongocampCore()`                           | The embedded server (`server.enabled` only): events, configuration, direct access. |
| `useMongocampServerApi(url, key?, token?)`     | Lower-level factory when you need to authenticate against a different URL/credential explicitly. |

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


