# Standalone & Docker

`apps/server` is the server without Nuxt: Nitro 3 with the core as its only handler, configured entirely by environment variables. It reports itself as `mongocamp-nitro-server`.

## Docker

Build the image from the repository root:

```bash
docker build -f apps/server/Dockerfile -t mongocamp-nitro-server .
docker run -p 8080:8080 -e CONNECTION_HOST=host.docker.internal mongocamp-nitro-server
```

The image is distroless Node 24 (about 214 MB, of which the server is 3 MB). It stops cleanly on `docker stop` (SIGTERM) and on `DELETE /system`.

### Docker Compose

```yaml
services:
  mongodb:
    image: mongo:7
    volumes:
      - mongodb-data:/data/db

  mongocamp:
    image: mongocamp-nitro-server
    build:
      context: .
      dockerfile: apps/server/Dockerfile
    ports:
      - '8080:8080'
    environment:
      CONNECTION_HOST: mongodb
      CONNECTION_DATABASE: mongocamp
      CORS_ORIGINS_ALLOWED: '["http://localhost:3000"]'
      DOCS_SWAGGER: 'true'
    depends_on:
      - mongodb

volumes:
  mongodb-data:
```

Open `http://localhost:8080/docs` for the API reference. The password of the first user `admin` is printed to the log of the first start:

```bash
docker compose logs mongocamp | grep -i password
```

## Without Docker

```bash
pnpm install
pnpm --filter mongocamp-nitro-server build
CONNECTION_HOST=localhost node apps/server/.output/server/index.mjs
```

`pnpm --filter mongocamp-nitro-server dev` runs it with reload.

## Logs

Every request is one JSON line on stdout, written by [evlog](https://www.evlog.dev), with the fields of the server under `mongocamp` (operation, user, collection, rows, error code). Collect them with the log driver of your platform. See [Request Logging & Metrics](/extensions/monitoring#wide-events-evlog).

```json
{"method":"GET","path":"/mongodb/collections/books/documents","status":200,"durationMs":13,"mongocamp":{"operation":"listDocuments","user":"admin","collection":"books","rows":120},"level":"info","service":"mongocamp-nitro-server"}
```

## Listener

The server listens on `SERVER_INTERFACE:SERVER_PORT` (default `0.0.0.0:8080`). Nitro's `NITRO_HOST`/`NITRO_PORT` (or `HOST`/`PORT`) win.

## Declared collections

`apps/server/collections/index.ts` exports the [declared collections](/server/declared-collections) of the standalone server; `plugins/collections.ts` registers them. The list is empty; an image built from this app adds its declarations there (and the schema library to the dependencies of `apps/server`):

```ts
// apps/server/collections/index.ts
import { ObjectId } from 'mongodb'
import { z } from 'zod'
import { defineMongocampCollection } from '@sfxcode/mongocamp-server-core'

export const declarations = [
  defineMongocampCollection({
    name: 'orders',
    schema: z.object({ _id: z.instanceof(ObjectId).optional(), customer: z.string(), qty: z.int().min(1) }),
    validation: 'error',
  }),
]
```

## Several instances

Instances can share a database. Users, roles, tokens, the token secret and the stored configurations live in it. Keep in mind:

- **Jobs** run in every instance; there is no lock between instances. Set `JOBS_ENABLED=false` on all instances but one. The built-in token cleanup is also safe to run concurrently.
- **Events** are delivered within the instance that handled the request.
- **Declared collections**: every instance syncs the validators at its start; only the first one changes anything.
- With `AUTH_CACHE_DB`, other instances keep their in-memory copy of a token for up to five minutes after it was revoked.

## Upgrading

From an older MongoCamp server or image: see the [migration guides](/migration/to-2.0).
