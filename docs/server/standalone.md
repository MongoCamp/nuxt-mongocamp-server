# Standalone & Docker

`apps/server` is the server without Nuxt: Nitro 3 with the core as its only handler, configured entirely by environment variables. It reports itself as `mongocamp-nitro-server` and replaces the Scala image directly: same port, same environment, same database.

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

The server listens on `SERVER_INTERFACE:SERVER_PORT` (default `0.0.0.0:8080`), like the Scala server. Nitro's `NITRO_HOST`/`NITRO_PORT` (or `HOST`/`PORT`) win.

## Several instances

Instances can share a database. Users, roles, tokens, the token secret and the stored configurations live in it. Keep in mind:

- **Jobs** run in every instance (Quartz was clustered, croner is not). Set `JOBS_ENABLED=false` on all instances but one. The built-in token cleanup is also safe to run concurrently.
- **Events** are delivered within the instance that handled the request.
- With `AUTH_CACHE_DB`, other instances keep their in-memory copy of a token for up to five minutes after it was revoked.

## Coming from the Scala image

Stop the Scala server, start this one with the same environment, and point clients at it. See [Migration from Scala](/migration/from-scala) and [Migration to 2.0](/migration/to-2.0).
