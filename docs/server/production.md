# Production Checklist

What to set and check before a MongoCamp server, embedded or standalone, goes live. The settings are configurations ([Configuration](/server/configuration)) or environment variables, which win.

## Secrets and authentication

- [ ] `AUTH_SECRET`: your own secret for the tokens, shared by every instance. Without it the server generates one and stores it in the database.
- [ ] Change the password of `admin`, which the first start printed to the log, or remove that user.
- [ ] Api keys only on the server: the module option `apiKey` is private and never sent to the browser. With an api key, `useMongocampEventApi(event)` calls run with the rights of the **key's** user, even when a token is given; in development a warning says so.
- [ ] Rate limiting of `/auth/login` and of Basic auth belongs in front of the server (reverse proxy, platform). The server compares passwords and api keys in constant time but does not count attempts.

## What clients may send

- [ ] `FILTER_OPERATORS_DENIED` keeps `$where`, `$function` and `$accumulator` out of filters, projections and updates (default). `AGGREGATION_STAGES_DENIED` does the same for pipelines, plus `$out` and `$merge`.
- [ ] Limits (2.5):
  - `BODY_MAX_BYTES` (64 MiB by default);
  - `PAGING_MAX_ROWS`, `EXPORT_MAX_DOCUMENTS` and `GRIDFS_UPLOAD_MAX_BYTES` (off by default; set them to what your app needs);
  - `IMPORT_MAX_BYTES` (1 GiB by default).
- [ ] Declared collections with `validation: 'error'`. The default `'warn'` stores invalid documents and only logs them.

## What the server answers

- [ ] `CORS_ORIGINS_ALLOWED`: the exact origins of your frontends. An empty list allows every origin without credentials.
- [ ] `ERRORS_EXPOSE_INTERNAL` stays `false`. Unexpected errors then answer a generic message, and the log has the details under the `x-request-id` of the answer.
- [ ] `SERVER_HEADER_ENABLED=false` hides the server name and version, if you prefer.
- [ ] `EXPORT_CSV_ESCAPE_FORMULAS=true` when users open csv exports in a spreadsheet.

## Database

- [ ] A replica set (or a sharded cluster): needed for live updates (otherwise the clients poll) and for atomic imports.
- [ ] Indexes: the declared ones are created at the start. Declare a new index on a large collection when the load is low, or create it first under its `mongocamp_idx_` name.
- [ ] Backups, including `mc_audit` if you need the history longer than its retention (`audit: { retentionDays }`, 365 by default).

## Operations

- [ ] `WATCH_MAX_STREAMS` (100) per instance, so the open live updates stay within the connection pool.
- [ ] Request logging and metrics, if you need them ([Request Logging & Metrics](/extensions/monitoring)).
- [ ] The standalone server handles `SIGTERM`. The embedded server closes with Nitro: live updates end first, then the jobs and the database connection.
