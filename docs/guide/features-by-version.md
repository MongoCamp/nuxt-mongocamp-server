# Features by Version

What each release added, with links to the documentation. Fixes and internal changes are in the [changelog](https://github.com/MongoCamp/nuxt-mongocamp-server/blob/main/CHANGELOG.md). New features are opt-in, and an application that changes nothing keeps its behaviour; 3.0 also changes a few defaults, each with a way back — see the [migration guide](/migration/to-3.0).

## 3.2 — field names

**Changed default**
- [Field names](/server/declared-collections#field-names-3-2) that start with `$` (any depth) or contain `.` at the top level are refused with `400` in inserts, replaces, imports and the stored values of updates; way back `DOCUMENTS_CHECK_FIELD_NAMES=false` or `checkFieldNames: false` per declaration

**3.2.1** (fixes)
- [Restore from the history](/server/declared-collections#audit) works with `versioned: { mode: 'timestamp' }` (it always answered `409`)

## 3.1 — consumer findings

- [`mongocamp:ready` reaches late listeners](/extensions/jobs#handlers-in-a-nuxt-app): a plugin that hooks it after the server is ready is called at once
- [One middleware list for all APIs](/guide/client-composables#the-client-outside-the-composables): `createMongocampApis(configuration, { middleware })` and `addMongocampMiddleware(apis, ...)`
- [Auth flows in the capabilities](/server/system): `authRegistration:open|invite`, `authRequireVerifiedEmail`, `authPasswordReset`, `authPasswordless`
- [`PATCH /auth/profile`](/server/auth#user-fields-3-0): a user changes its own `displayName`
- `DELETE /system/queue/{id}` answers `409` (code `4094`) for a running job

**3.1.1** (fixes)
- [Acting for a user](/guide/authentication#acting-for-a-user): the history routes, `withDeleted`, copy / clear and the bucket files collections are decided by the user acted for; audit records carry `actedBy`
- Uploads keep UTF-8 file names of the multipart part (and a `"` sent as `%22`)

**3.1.2** (fixes)
- [Audit records in the generated client](/server/declared-collections#audit) keep their own id (`id`) and `actedBy`; `history()` of the typed composable gives `id` as hex string for `restoreVersion`

## 3.0 — security, auth flows, events, AI

**Changed defaults** ([migration guide](/migration/to-3.0))
- [`validation: 'error'`](/server/declared-collections#modes) for declared collections, with a start-time report of stored invalid documents
- [`USERS_READ_HIDE_API_KEY=true`](/server/documents), `*` grants no longer reach the server's own collections and buckets ([auth](/server/auth))
- [Stored defaults follow new defaults](/server/configuration), nothing is rewritten
- [Failed logins limited by default](/server/configuration) (`RATE_LIMIT_LOGIN=10/15m`); the 2.x aliases `featureSwitches`, `/system/monitoring/jvm` and `LOGGING_METRICS_MONGODB_JVM` are removed
- A [security review](/server/access#aggregations-that-read-other-collections-3-0): expressions, `distinct`, `$lookup` / `$unionWith`, history, whole-collection and whole-bucket routes, rate limits, image variants

**Auth** (all opt-in)
- [Optional user fields](/server/auth#user-fields-3-0): `email`, `emailVerified`, `displayName`, `disabled`, `lastLoginAt`
- [Sessions with rotating refresh tokens](/server/auth#sessions-with-refresh-rotation-3-0-opt-in) in an httpOnly cookie, reuse detection, list and revoke
- [Registration, verification, password reset](/server/auth#registration-verification-password-reset-3-0-opt-in) and [login by link or code](/server/auth#passwordless-login-3-0-opt-in), mails through `mongocamp:auth:mail`
- [Client flows](/guide/authentication#registration-verification-reset-login-links-sessions-3-0) in `useMongocampAuth()` and the standalone client

**Events**
- [Job queue](/extensions/jobs#job-queue-3-0): one-off jobs with retries, dead letters, dedupe, exactly-once claim across instances
- [Webhooks](/extensions/webhooks) of document events: HMAC-signed, retried, delivery log, SSRF guard
- [Transactional outbox](/server/transactions): events of transactions are committed with the writes

**AI**
- [Embeddings](/server/declared-collections#embeddings-3-0) kept in sync through the queue, `mongocamp embed`
- [MCP endpoint](/extensions/mcp) for AI clients, with the rights of a user

**Developer experience**
- [Hooks in the declaration](/server/declared-collections#hooks-in-the-declaration-3-0) typed by the schema; global `MongocampDocument<'orders'>` and `MongocampExpanded<'orders', 'customerId'>`; `_id` in the declared types
- [One error type](/guide/client-composables#errors) (`MongocampRequestError`) for every call; `replace` / `patch` names
- [Long filters in request bodies](/server/filters) (`$lucene`, automatic in `find`), `_id` prefixes as index ranges
- [Response compression](/server/configuration) (`RESPONSE_COMPRESSION`) and about a third faster large reads
- A Playwright browser suite in CI, contract coverage of the main server

## 2.11 — schema evolution, files, operations

**Schema evolution and content**
- [Migrations](/server/migrations#migrations) in `server/mongocamp/migrations/`: run once per database, in order, at the start; a lock across instances; `MIGRATIONS_ON_START`; `mongocamp migrate`; `GET /system/migrations`
- [Seeds](/server/migrations#seeds): idempotent upserts by key, typed by the declaration; `SEED_ON_START` in development
- [Restore a document from its audit history](/server/declared-collections#audit) (`restoreVersion`)
- [`drafts` behaviour](/server/declared-collections#drafts): published state and working copy, `publish` / `unpublish` / `discard-draft`, `drafts=true` for editors

**Files**
- [Declared buckets](/server/files#declared-buckets): size limits, types checked from the content, typed metadata, owner and access rules; [`useMongocampBucket`](/guide/client-composables#usemongocampbucket-name)
- [Signed, expiring file links](/server/files#signed-links) and their revocation
- [Image variants](/server/files#image-variants) with the optional `sharp`
- [File references](/server/files#file-references) in declarations: checked, expanded, deleted with the document

**Operations**
- [Health endpoints](/server/production#operations) `/health/live` and `/health/ready`, `HEALTHCHECK` in the [Docker images](/server/standalone#docker)
- [OpenTelemetry tracing](/server/production#operations): `tracing()`, `OTEL_ENABLED`
- [Rate limiting](/server/configuration#migrations-seeds-files-and-operations-2-11) of failed logins and requests, memory or MongoDB store
- [Backups and restores](/server/production#operations): job `mongocamp.BackupJob`, `mongocamp backup` / `restore`, `/system/backups`
- [Tutorial step 11](/tutorial/11-migrations-files): a migration and an avatar upload

## 2.10 — access rules, data API, developer tooling

- [Access rules](/server/access#collection-rules) per collection: who reads, creates, updates and deletes which documents
- [Field rules](/server/access#field-rules): hidden and read-only fields per role
- [`tenant` behaviour](/server/access#multi-tenancy)
- [Transactions in server code and `POST /mongodb/batch`](/server/transactions)
- [Declared views](/server/views): named aggregations with typed parameters
- [Nested and typed `expand`](/server/declared-collections#nested-expand-2-10) and [live updates of referenced documents](/server/declared-collections#live-updates-of-referenced-documents-2-10)
- [Full-text search](/server/declared-collections#full-text-search-2-10) (`search` behaviour, `q`)
- [Test helpers](/guide/tooling#test-helpers), the [`mongocamp` command line](/guide/tooling#command-line-mongocamp), the [Nuxt DevTools tab](/guide/tooling#nuxt-devtools), a [client without Nuxt](/guide/tooling#a-client-without-nuxt)

## 2.8 — configuration insight and runtimes

- [Where a configuration value comes from](/server/configuration#where-settings-come-from) (`source`, `defaultValue`, `isDefault`) and a warning for [outdated stored values](/server/configuration#after-an-upgrade)
- `timestamps.preserveOnUpdate` for [administrators' writes](/server/declared-collections#timestamps)
- The version of the core in `/version`; one name per side for the API composables ([`useMongocampEventApi`](/guide/server-composables))
- `extendedJson` on writes that can answer a [version conflict](/server/declared-collections#versioned)
- [Docker images for Bun and Deno](/server/standalone#bun-and-deno-images)

## 2.7 — acting for users

- [Acting for a user](/guide/authentication#acting-for-a-user) (`X-AUTH-ACT-AS`)
- `timestamps.preserveOnInsert` and `owner.preserveOnInsert` for imports and restores by administrators ([behaviours](/server/declared-collections#behaviours))

## 2.6 — references, limits, client entry

- Declared references match ids in [Lucene filters](/server/filters); `referencedBy` and index details in the [declaration answer](/server/declared-collections#relations)
- [Limits in the capabilities](/server/system#capabilities), own error codes for 413
- A capped export says so ([end marker](/server/import-export#end-marker))
- [Reset a configuration](/server/configuration) to its default
- Version conflicts answer the stored document in the request's [Extended JSON mode](/guide/extended-json#choosing-the-format)
- [Search the files of a bucket](/server/system) with Lucene; `USERS_READ_HIDE_API_KEY`
- The public client entry `createMongocampApis` ([the client outside the composables](/guide/client-composables#the-client-outside-the-composables))

## 2.5 — hardening

- JavaScript operators are refused in client filters (`FILTER_OPERATORS_DENIED`)
- [Configurable request limits](/server/configuration#limits): body, paging, export, uploads, live update queues
- CORS by the spec, constant-time API keys, generic 500s ([production checklist](/server/production))
- The [tutorial "a small shop"](/tutorial/), tested as an app

## 2.4 — indexes, relations, server collection

- [Indexes in the declaration](/server/declared-collections#indexes), synced at the start
- [References and `expand`](/server/declared-collections#relations), also in live updates and the [typed composable](/guide/client-composables#expanding-references)
- [The server collection](/guide/server-composables#usemongocampservercollection-name-user): the rules of the API in server code

## 2.3 — declared collections, behaviours, live updates

- [Declared collections](/server/declared-collections) with any Standard Schema (Zod, Valibot, ArkType): types, validation, the MongoDB validator; a [validator from existing data](/server/declared-collections#a-validator-from-existing-data)
- [Behaviours](/server/declared-collections#behaviours): `timestamps`, `owner`, `softDelete`, `versioned`, `audit`, `protectedFields`
- [Before-hooks](/extensions/events#before-hooks) that change or refuse writes; read scopes
- [Live updates](/guide/client-composables#usemongocamplive-name-options) as Server-Sent Events on change streams
- The [typed composable `useMongocampCollection`](/guide/client-composables#usemongocampcollection-name)

## 2.2 — Nitro plugins

- [Extensions as Nitro plugins](/extensions/) on the hooks of the server (`mongocamp:ready`, `mongocamp:<event>`)

## 2.1 — jobs and wide events

- [Job handlers at runtime](/extensions/jobs#handlers), jobs per instance (`JOBS_ENABLED`)
- [Wide request events with evlog](/extensions/monitoring#wide-events-evlog)
- This documentation site

## 2.0 — the Nitro server

The MongoCamp server in TypeScript, embedded in Nuxt or [standalone](/server/standalone), with the API of the Scala server and these changes ([migration guide](/migration/to-2.0)):

- [Relaxed Extended JSON](/guide/extended-json) as the document format
- [Lucene filters](/server/filters) with Lucene's boolean rules, typed values, index-friendly wildcards, UTC dates
- [Cursor paging](/server/paging#cursor-paging-after) and [skipping the count](/server/paging#skipping-the-count-count-none)
- [404 for missing resources](/server/errors#missing-resources), [all-or-nothing imports](/server/import-export#all-or-nothing)
- [Salted password hashes](/server/auth#passwords), upgraded at login

## 1.x

The Nuxt module as a client of the Scala server ([migration from Scala](/migration/from-scala)).
