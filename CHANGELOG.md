# Changelog


## v3.2.1

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v3.2.0...v3.2.1)

### 🩹 Fixes

- Restore from history with versioned mode timestamp ([6238d66](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6238d66))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v3.2.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v3.1.2...v3.2.0)

### 🚀 Enhancements

- ⚠️  Refuse $ and dotted top-level field names in writes ([175b087](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/175b087))

### ✅ Tests

- Wait for webhook delivery logs and queue job state (flaky on CI) ([8937c72](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/8937c72))

#### ⚠️ Breaking Changes

- ⚠️  Refuse $ and dotted top-level field names in writes ([175b087](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/175b087))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v3.1.2

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v3.1.1...v3.1.2)

### 🩹 Fixes

- **client:** Audit records keep their own id and actedBy ([49c1bcb](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/49c1bcb))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v3.1.1

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v3.1.0...v3.1.1)

### 🩹 Fixes

- Act-as scope for history, withDeleted, copy/clear; UTF-8 upload names ([cb77c47](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/cb77c47))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v3.1.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v3.0.0...v3.1.0)

### 🚀 Enhancements

- Fixes from the 3.0 consumer findings (nuxt-ui-mongocamp) ([ad57907](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/ad57907))

### 🩹 Fixes

- **types:** Export ReferenceTo and Schemas from the core ([532f95d](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/532f95d))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v3.0.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.11.0...v3.0.0)

**Upgrading from 2.x:** read the [migration guide to 3.0](https://mongocamp.github.io/nuxt-mongocamp-server/migration/to-3.0) — a few default changes and removed 2.x-deprecated names, each with a one-line way back; a 2.11 database starts unchanged.

### 🚀 Enhancements

- **config:** Stored earlier defaults follow the current default without rewriting the stored document (plan 12 phase 7) ([5b8d776](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/5b8d776))
- ⚠️  Remove the deprecated gnerateNewApiKeyForUser alias (plan 12 phase 8) ([7a3ed5e](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7a3ed5e))
- ⚠️  USERS_READ_HIDE_API_KEY defaults to true; migration guide to 3.0 started (plan 12 phase 8) ([349a739](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/349a739))
- ⚠️  Validation 'error' by default for declared collections, start-time report of stored invalid documents (plan 12 phase 9) ([faa0794](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/faa0794))
- ⚠️  _id in the declared document types, validation ignores an undeclared _id (plan 12 phase 10) ([6418947](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6418947))
- **client:** One catchable error type, MongocampRequestError as a ResponseError subclass from every client call (plan 12 phase 11) ([51b1adf](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/51b1adf))
- ⚠️  Remove the deprecated server name useMongocampApi(event) (plan 12 phase 12) ([3a441c0](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/3a441c0))
- ⚠️  _-prefixed files in server/mongocamp/ are helpers, not declarations (plan 12 phase 12) ([0a6614b](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/0a6614b))
- **client:** Replace and patch as clear names of useMongocampApiCollection update and updatePartial; migration guide (plan 12 phase 12) ([06f5550](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/06f5550))
- ⚠️  Type-checked generated client without @ts-nocheck, nullable JobInformation fields (plan 12 phase 13) ([7217619](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7217619))
- **collections:** Hooks in the declaration, typed by the schema (plan 12 phase 14) ([73f6365](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/73f6365))
- **types:** MongocampDocument<'orders'> and MongocampExpanded<'orders', 'customerId'> in client and server code (plan 12 phase 14) ([7e1810a](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7e1810a))
- **lucene:** A hex prefix on _id is an ObjectId range the index serves; quoted date-like text documented (plan 12 phase 17) ([9d80519](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/9d80519))
- **documents:** Lucene filters in the body of many/update and many/delete ($lucene) (plan 12 phase 19) ([393de3a](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/393de3a))
- **client:** The typed find sends filters longer than 2000 characters in the body of a search (plan 12 phase 19) ([1e6f5c5](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/1e6f5c5))
- **http:** Opt-in RESPONSE_COMPRESSION, gzip/deflate of JSON and text answers, streamed (plan 12 phase 20) ([a46f5b3](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/a46f5b3))
- **auth:** Optional user fields email, emailVerified, displayName, identities, disabled, lastLoginAt (plan 12 phase 22) ([87f79e8](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/87f79e8))
- **auth:** Opt-in sessions with rotating refresh tokens, reuse detection, list and revoke (plan 12 phase 23) ([c603c48](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/c603c48))
- **module:** The token refresh uses the session cookie when the server answered a session (plan 12 phase 23) ([ded61c8](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/ded61c8))
- **auth:** Opt-in registration (open / invite), e-mail verification and password reset with mails through auth:mail (plan 12 phase 24) ([dac28b8](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/dac28b8))
- **auth:** Opt-in passwordless login by magic link or 6-digit code (plan 12 phase 25) ([6244a43](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6244a43))
- **client:** Auth flows in useMongocampAuth and the standalone client: register, verify, reset, login link, sessions (plan 12 phase 28) ([2ba8b93](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/2ba8b93))
- **queue:** Durable job queue with atomic claim, lease, retries with backoff, dead letter, dedupe key; admin routes and DevTools tab (plan 12 phase 29) ([f53119f](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/f53119f))
- **webhooks:** Outbound webhooks of document events, HMAC-signed, delivered through the queue, SSRF guard (plan 12 phase 30) ([de99f61](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/de99f61))
- **events:** Transactional outbox, the events of a transaction are committed with its writes (plan 12 phase 31) ([727ee65](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/727ee65))
- **collections:** Embedding behaviour, a vector of text fields kept in sync through the job queue (plan 12 phase 32) ([f7178ef](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/f7178ef))
- **mcp:** MCP endpoint /mcp with the rights of the caller, read tools by default, writes opt-in (plan 12 phase 34) ([48c6ea3](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/48c6ea3))
- ⚠️  Remove the 2.x aliases that were announced for removal in 3.0 ([2a641ae](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/2a641ae))
- ⚠️  Limit failed logins by default (RATE_LIMIT_LOGIN=10/15m) ([3ef4ac4](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/3ef4ac4))

### 🔥 Performance

- **documents:** Page answers without the JSON replacer, document conversion as loops, cheaper dates (+36 % on 1000-row pages) (plan 12 phase 20) ([69d07d7](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/69d07d7))

### 🩹 Fixes

- **files:** Pixel limit and render cap for image variants (security review M5, plan 12 phase 1) ([0947fb3](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/0947fb3))
- **rate-limit:** Count requests by address before auth and by verified user, count failed logins before the password check (security review M3, M4) ([8fb5124](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/8fb5124))
- **access:** Scopes and field rules for expressions, distinct, lookups, history; no internal names for * grants; whole-bucket and whole-collection routes need administrate (security review H1-H5, M1, M2, L1-L3) ([3b307e6](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/3b307e6))
- **validator:** Type the tenant field as text, ObjectId or number in the MongoDB validator (was date) ([6cd9f3e](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6cd9f3e))
- **validation:** Sent Int64 and Int32 values keep their BSON type after the schema validation (plan 12 phase 18) ([f6b655e](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/f6b655e))
- **playground:** Read the admin role only with a session, no 401 in the SSR log before the login (plan 12 phase 21) ([92b5453](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/92b5453))
- **auth:** An ended session (401/403 on refresh or logout) is logged as info, not as an error (plan 12 phase 21) ([26988d3](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/26988d3))
- **auth:** The refresh token of a session is only a cookie for browsers, in the body on request (plan 12 phase 23 review) ([0c81d56](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/0c81d56))
- **build:** Zod is a dependency of the core (the MCP tools import it), unbuild refused to bundle it ([625bbea](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/625bbea))
- **transactions:** Count and read one after the other inside a transaction ([8a4ebb9](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/8a4ebb9))

### 💅 Refactors

- **http:** One adapter for h3's internal route list, checked against the spec (plan 12 phase 15) ([32cbb3e](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/32cbb3e))

### 📖 Documentation

- Features by version, useMongocampBucket in the client composables ([99450c9](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/99450c9))
- **test:** The Mongoose example from one source file for the page and the contract test (plan 12 phase 5) ([fff252f](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/fff252f))
- Access, grants, files and rate limits after the 3.0 security review ([ca10fde](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/ca10fde))
- **auth:** Identities are prepared for a later OAuth feature, no OAuth login in 3.0 ([29d390c](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/29d390c))
- **spec:** MfaEnabled is prepared for a later two-factor login, no TOTP in 3.0 ([da97f67](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/da97f67))
- **embedding:** No built-in vector search (it needs MongoDB Atlas), the vector is for server code ([4f5657d](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/4f5657d))
- Migration guide to 3.0 with upgrade steps and what is new, 3.0 in features by version, llms.txt (plan 12 phase 35) ([d385ed2](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/d385ed2))
- Everything of plan 12 ships in 3.0.0, the 3.1 / 3.2 notes say 3.0 ([e41a936](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/e41a936))

### 📦 Build

- **types:** Runtime types without #app, typecheck the node tsconfig projects (plan 12 phase 6) ([89dd56b](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/89dd56b))
- **types:** NoPropertyAccessFromIndexSignature for new code paths, checked by typecheck:strict (plan 12 phase 16) ([a26f900](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/a26f900))

### ✅ Tests

- **contract:** HTTP contract tests for the 2.11 features (CI coverage thresholds) ([41c3e86](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/41c3e86))
- **auth:** Token refresh timer as a pure function with unit tests (plan 12 phase 3) ([c6d5a48](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/c6d5a48))
- **contract:** Measure the main server of the global setup in the contract coverage, raise the floor (plan 12 phase 4) ([9fa3af8](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/9fa3af8))
- **browser:** Playwright suite for hydration, payload revival, login with token refresh and live lists, CI job (plan 12 phase 2) ([d63fa89](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/d63fa89))
- **bench:** Read benchmark with oha against a seeded server (plan 12 phase 20) ([32c0a5e](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/32c0a5e))
- **browser:** Register, verify and log in with useMongocampAuth (plan 12 phase 28) ([a6970fc](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/a6970fc))
- **contract:** Pace the chunks of the import rollback test, Node's fetch could send them as one ([7a32ce2](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7a32ce2))
- **migrations:** A lease of a second in the lock takeover test, 300 ms could end before the check on a busy machine ([dcc3116](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/dcc3116))
- **watch:** No event for a new document outside the filter or scope (security review L2) ([ea387e0](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/ea387e0))
- **contract:** Queue, webhooks and MCP over HTTP (contract coverage floor) ([cba6831](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/cba6831))

### 🎨 Styles

- **test:** Quote props in the static server helper ([dd56d1b](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/dd56d1b))

### 🤖 CI

- Run the tests on Node 22 and 24, actions/cache v6 ([709eb60](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/709eb60))

#### ⚠️ Breaking Changes

- ⚠️  Remove the deprecated gnerateNewApiKeyForUser alias (plan 12 phase 8) ([7a3ed5e](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7a3ed5e))
- ⚠️  USERS_READ_HIDE_API_KEY defaults to true; migration guide to 3.0 started (plan 12 phase 8) ([349a739](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/349a739))
- ⚠️  Validation 'error' by default for declared collections, start-time report of stored invalid documents (plan 12 phase 9) ([faa0794](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/faa0794))
- ⚠️  _id in the declared document types, validation ignores an undeclared _id (plan 12 phase 10) ([6418947](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6418947))
- ⚠️  Remove the deprecated server name useMongocampApi(event) (plan 12 phase 12) ([3a441c0](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/3a441c0))
- ⚠️  _-prefixed files in server/mongocamp/ are helpers, not declarations (plan 12 phase 12) ([0a6614b](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/0a6614b))
- ⚠️  Type-checked generated client without @ts-nocheck, nullable JobInformation fields (plan 12 phase 13) ([7217619](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7217619))
- ⚠️  Remove the 2.x aliases that were announced for removal in 3.0 ([2a641ae](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/2a641ae))
- ⚠️  Limit failed logins by default (RATE_LIMIT_LOGIN=10/15m) ([3ef4ac4](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/3ef4ac4))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.11.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.10.0...v2.11.0)

### 🚀 Enhancements

- **server-core:** Migrations, seeds, restore from audit, drafts (plan 11 D, phases 1-6) ([bf4e75e](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/bf4e75e))
- **server-core:** Declared buckets, signed links, image variants, file refs (plan 11 F, phases 7-10) ([cdd9c4f](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/cdd9c4f))
- **server-core:** Health endpoints, OpenTelemetry, rate limiting, backups (plan 11 I, phases 11-14) ([b568d28](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/b568d28))

### 📖 Documentation

- Migrations & seeds, files, drafts and restore, operations for 2.11 (plan 11 phase 15) ([8806bc7](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/8806bc7))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.10.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.9.0...v2.10.0)

### 🚀 Enhancements

- Access rules, data API depth, developer tooling (2.10.0) ([005c97d](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/005c97d))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.9.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.8.0...v2.9.0)

### 🩹 Fixes

- **server-core:** An empty apiKey is no key — stored "" becomes null at start, so the api-key index stays unique ([2d28922](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/2d28922))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.8.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.7.2...v2.8.0)

### 🚀 Enhancements

- **server:** Docker images for Bun and Deno ([c637d3b](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/c637d3b))
- **server-core:** Consumer findings round 2 (2.8.0) ([ab51678](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/ab51678))

### 🩹 Fixes

- **dependencies:** Update @nuxt/kit, @nuxt/devtools, @nuxt/schema, evlog, and nuxt to latest versions ([abc8e48](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/abc8e48))
- **server-core:** Answer a missing index on delete with 404 on MongoDB 9.0 ([1a959aa](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/1a959aa))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.7.2

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.7.1...v2.7.2)

### 🩹 Fixes

- **server-core:** Upgrade the Scala defaults of AGGREGATION_STAGES_DENIED and DOCS_SWAGGER ([4c453fc](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/4c453fc))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.7.1

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.7.0...v2.7.1)

### 🩹 Fixes

- **server-core:** Upgrade a stored old default of CORS_HEADERS_EXPOSED ([e351cdd](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/e351cdd))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.7.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.6.1...v2.7.0)

### 🚀 Enhancements

- **server-core:** Act for a user (X-AUTH-ACT-AS) and timestamps.preserveOnInsert ([f2e3ce4](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/f2e3ce4))
- **server-core:** Owner.preserveOnInsert keeps the owner an administrator's insert sends ([aeb0b98](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/aeb0b98))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.6.1

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.6.0...v2.6.1)

### 🩹 Fixes

- **server-core:** Downloads of files with non-ASCII names ([bf48a96](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/bf48a96))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.6.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.5.0...v2.6.0)

### 🚀 Enhancements

- **server-core:** Match declared refs by id in Lucene filters, referencedBy and many in the declaration ([64fadb8](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/64fadb8))
- **server-core:** Index details and origin in the declaration answer ([457cfd4](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/457cfd4))
- **server-core:** A capped export says so (end marker, x-export-max-documents) ([4675e40](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/4675e40))
- **server-core:** Limits in the capabilities, own codes for 413 ([6cde8f5](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6cde8f5))
- **server-core:** Reset a configuration, upgrade a legacy grant-denied 401 ([81a227a](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/81a227a))
- **server-core:** Version conflicts answer current in the Extended JSON mode of the request ([4d27bfb](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/4d27bfb))
- Public client entry with createMongocampApis and Long-safe JSON, generateNewApiKeyForUser ([c7138b2](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/c7138b2))
- **server-core:** Search the files of a bucket with Lucene, PAGING_MAX_ROWS for file lists ([417837d](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/417837d))
- **server-core:** USERS_READ_HIDE_API_KEY leaves apiKey out of mc_users document reads ([bcb09fa](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/bcb09fa))

### 📖 Documentation

- Changes in 2.6 (refs filter, declaration, limits, reset, file search, client entry) ([dee7576](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/dee7576))

### 🏡 Chore

- Create the GitHub release after the push ([2bb6ce7](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/2bb6ce7))

### ✅ Tests

- **server-core:** 60 configurations ([85bf295](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/85bf295))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.5.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.4.0...v2.5.0)

### 🚀 Enhancements

- **server-core:** Deny JavaScript operators in client filters ([9966cfc](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/9966cfc))
- **server-core:** Configurable request limits ([521b776](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/521b776))

### 🩹 Fixes

- **playground:** No credentials in public config, no api-key routes ([8f55142](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/8f55142))
- **server-core:** CORS by the spec, constant-time api keys, generic 500s ([b4b291d](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/b4b291d))
- **server-core:** Close live updates first, retry the change stream probe ([d3892f1](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/d3892f1))
- **module:** No state shared between requests, latest page wins ([cef06a9](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/cef06a9))
- **module:** SSE chunking, bounded live patches, escaped field filters ([2cbb71f](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/2cbb71f))
- **module:** Typed documents are accepted as targets of writes ([7511f04](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7511f04))
- **server-core:** Deny JavaScript operators in bucket file filters, keep Vary ([29807cd](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/29807cd))

### 💅 Refactors

- **server-core:** Stricter compiler flags, fewer casts ([aba1651](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/aba1651))
- **server-core:** Documented public API, missing type exports ([eaf7894](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/eaf7894))
- **server-core:** One input layer for every route ([9ce0b2d](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/9ce0b2d))
- **module:** Defaults, kit logger, no server bundle with an external server ([9c37730](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/9c37730))

### 📖 Documentation

- Install line, next steps and errors of server routes ([d3e064e](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/d3e064e))
- Tutorial "a small shop" with a tested app, production checklist ([0fbd852](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/0fbd852))
- Changes in 2.5, consistency pass, final coverage floor ([a1a6986](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/a1a6986))

### 🏡 Chore

- Typecheck and generated-code checks in CI ([6f371b8](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6f371b8))

### ✅ Tests

- Coverage floors, tests for copy, auth bodies, secrets, status ([a1d2f05](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/a1d2f05))
- Nuxt e2e with the embedded server; fix BSON values in the SSR payload ([5f5c73b](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/5f5c73b))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.4.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.3.0...v2.4.0)

### 🚀 Enhancements

- **server-core:** Indexes in the declaration ([271160d](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/271160d))
- Sync declared indexes at the start ([5966c7c](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/5966c7c))
- **server-core:** Typed server collection ([195a0b7](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/195a0b7))
- **server-core:** Refs in the declaration ([2e07380](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/2e07380))
- **server-core:** Expand references on reads ([2ed7cc0](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/2ed7cc0))
- Expand in live updates and the client composables ([6e2ec64](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6e2ec64))

### 💅 Refactors

- **server-core:** Document service for the reads ([eddf969](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/eddf969))
- **server-core:** Document service for the writes ([8e8888c](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/8e8888c))

### 📖 Documentation

- Behaviours and live updates are 2.3.0 ([6df6915](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6df6915))
- Indexes, relations and the server collection ([fd2f13b](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/fd2f13b))

### 🤖 CI

- Checkout and setup-node v5 (Node 24 actions) ([6e77783](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6e77783))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.3.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.2.0...v2.3.0)

### 🚀 Enhancements

- **server-core:** Awaited write interceptors for document writes ([7034b0f](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7034b0f))
- **server-core:** Before-hooks in the single-document routes ([3ea9e95](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/3ea9e95))
- **server-core:** Before-hooks in the many-document routes and the import ([872abbe](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/872abbe))
- Before-hooks as Nitro hooks mongocamp:document:before* ([808ea31](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/808ea31))
- Validation errors name the refused fields in issues ([474e9d7](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/474e9d7))
- **server-core:** Declared collections with a Standard Schema ([6cc056d](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/6cc056d))
- **server-core:** Validate documents of declared collections ([f88f54b](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/f88f54b))
- **server-core:** Convert declared schemas to MongoDB $jsonSchema ([c15d1be](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/c15d1be))
- **server-core:** Set the MongoDB validator of declared collections at start ([c605bd7](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/c605bd7))
- Suggest a MongoDB validator from the data of a collection ([2f9dce2](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/2f9dce2))
- Declared collections from server/mongocamp in the Nuxt module ([7e2c0a1](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7e2c0a1))
- Typed collection composable useMongocampCollection ([982df76](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/982df76))
- **server-core:** Behaviour flags of declared collections ([bbac0e1](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/bbac0e1))
- **server-core:** Guard stage for fields of behaviours and protected fields ([778b9ba](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/778b9ba))
- **server-core:** Timestamps behaviour ([eb5219a](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/eb5219a))
- **server-core:** Document:beforeRead scopes every read and write target ([0e81ea2](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/0e81ea2))
- **server-core:** A delete hook can update instead of delete ([ff1e327](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/ff1e327))
- Soft delete behaviour ([ea64db2](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/ea64db2))
- **server-core:** Owner behaviour ([8e55d43](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/8e55d43))
- Versioned writes with 409 and the stored document ([9971724](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/9971724))
- **server-core:** Audit behaviour ([c1f03e4](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/c1f03e4))
- History of documents and collections from the audit records ([a41e3e9](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/a41e3e9))
- Live updates as Server-Sent Events on change streams ([44ea72d](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/44ea72d))
- UseMongocampLive, a live list in one line ([14aaf0e](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/14aaf0e))
- Behaviours in the typed composable ([1819974](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/1819974))

### 🩹 Fixes

- **server-core:** Tell a changed declaration from a manual validator change ([0b30925](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/0b30925))

### 📖 Documentation

- Declared collections, before-hooks and typed composable; standalone declarations ([e6412cf](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/e6412cf))
- Behaviours, live updates and Coming from Mongoose; replica set in CI ([156f804](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/156f804))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.2.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.1.0...v2.2.0)

### 🚀 Enhancements

- Nitro 3 plugins instead of the Scala plugin model ([e71a8c6](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/e71a8c6))
- Fix the open caveats of nuxt-ui-mongocamp ([7e01653](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7e01653))

### 🩹 Fixes

- **docs:** Own tsconfig for the VitePress build ([304f784](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/304f784))

### 📖 Documentation

- Describe the server without the Scala and JVM history ([964efa6](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/964efa6))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.1.0

[compare changes](https://github.com/MongoCamp/nuxt-mongocamp-server/compare/v2.0.0...v2.1.0)

### 🚀 Enhancements

- **server-core:** Register job handlers at runtime and switch jobs per instance ([153d870](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/153d870))
- Wide request events with evlog ([7a4c5d2](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/7a4c5d2))

### 📖 Documentation

- VitePress 2 documentation site ([1aecfb1](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/1aecfb1))

### 🤖 CI

- Run lint and tests on Node 24 ([d61ac9a](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/d61ac9a))
- Run the database and contract tests against MongoDB 7 ([b4acc8b](https://github.com/MongoCamp/nuxt-mongocamp-server/commit/b4acc8b))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v2.0.0

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.10.0...v2.0.0)

### 🚀 Enhancements

- **server-core:** Cursor paging for document and file lists ([579220e](https://github.com/MongoCamp/mongocamp-nuxt/commit/579220e))
- ⚠️  OpenAPI spec 2.0.0 and the 2.0.0 pre-release line ([5cf886d](https://github.com/MongoCamp/mongocamp-nuxt/commit/5cf886d))
- **server-core:** ⚠️  Lucene filters follow Lucene's boolean rules ([558c66c](https://github.com/MongoCamp/mongocamp-nuxt/commit/558c66c))
- **server-core:** ⚠️  Type Lucene values as users expect, empty filter matches all ([942452d](https://github.com/MongoCamp/mongocamp-nuxt/commit/942452d))
- **server-core:** ⚠️  Case-sensitive Lucene wildcards that use indexes ([a448724](https://github.com/MongoCamp/mongocamp-nuxt/commit/a448724))
- **server-core:** ⚠️  Dates without offset in filters are UTC ([1e7a5ae](https://github.com/MongoCamp/mongocamp-nuxt/commit/1e7a5ae))
- ⚠️  Relaxed Extended JSON as the default document format ([2b88947](https://github.com/MongoCamp/mongocamp-nuxt/commit/2b88947))
- **server-core:** ⚠️  Answer missing resources with 404 ([fd36bb7](https://github.com/MongoCamp/mongocamp-nuxt/commit/fd36bb7))
- **server-core:** ⚠️  An aborted import stores nothing ([59ca37a](https://github.com/MongoCamp/mongocamp-nuxt/commit/59ca37a))
- **server-core:** ⚠️  Valid JSON schemas and sampled schema analysis ([e112982](https://github.com/MongoCamp/mongocamp-nuxt/commit/e112982))
- **server-core:** ⚠️  Salted scrypt password hashes, upgraded at login ([9c45d70](https://github.com/MongoCamp/mongocamp-nuxt/commit/9c45d70))
- **server-core:** ⚠️  Remove the Scala legacy paths ([054727b](https://github.com/MongoCamp/mongocamp-nuxt/commit/054727b))

### 🔥 Performance

- **server-core:** Look up api keys through a partial unique index ([7952c3b](https://github.com/MongoCamp/mongocamp-nuxt/commit/7952c3b))
- **server-core:** Count paged results in parallel and let clients skip the count ([a7a1fdc](https://github.com/MongoCamp/mongocamp-nuxt/commit/a7a1fdc))

### 🩹 Fixes

- **playground:** Create the administrator of .env in the embedded database ([8507cbc](https://github.com/MongoCamp/mongocamp-nuxt/commit/8507cbc))

### 📖 Documentation

- Migration guide to 2.0 ([282e1aa](https://github.com/MongoCamp/mongocamp-nuxt/commit/282e1aa))

#### ⚠️ Breaking Changes

- ⚠️  OpenAPI spec 2.0.0 and the 2.0.0 pre-release line ([5cf886d](https://github.com/MongoCamp/mongocamp-nuxt/commit/5cf886d))
- **server-core:** ⚠️  Lucene filters follow Lucene's boolean rules ([558c66c](https://github.com/MongoCamp/mongocamp-nuxt/commit/558c66c))
- **server-core:** ⚠️  Type Lucene values as users expect, empty filter matches all ([942452d](https://github.com/MongoCamp/mongocamp-nuxt/commit/942452d))
- **server-core:** ⚠️  Case-sensitive Lucene wildcards that use indexes ([a448724](https://github.com/MongoCamp/mongocamp-nuxt/commit/a448724))
- **server-core:** ⚠️  Dates without offset in filters are UTC ([1e7a5ae](https://github.com/MongoCamp/mongocamp-nuxt/commit/1e7a5ae))
- ⚠️  Relaxed Extended JSON as the default document format ([2b88947](https://github.com/MongoCamp/mongocamp-nuxt/commit/2b88947))
- **server-core:** ⚠️  Answer missing resources with 404 ([fd36bb7](https://github.com/MongoCamp/mongocamp-nuxt/commit/fd36bb7))
- **server-core:** ⚠️  An aborted import stores nothing ([59ca37a](https://github.com/MongoCamp/mongocamp-nuxt/commit/59ca37a))
- **server-core:** ⚠️  Valid JSON schemas and sampled schema analysis ([e112982](https://github.com/MongoCamp/mongocamp-nuxt/commit/e112982))
- **server-core:** ⚠️  Salted scrypt password hashes, upgraded at login ([9c45d70](https://github.com/MongoCamp/mongocamp-nuxt/commit/9c45d70))
- **server-core:** ⚠️  Remove the Scala legacy paths ([054727b](https://github.com/MongoCamp/mongocamp-nuxt/commit/054727b))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.10.0

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.9.2...v1.10.0)

### 🚀 Enhancements

- **server:** Workspace, server core and contract harness for the Nitro server ([dcd71e4](https://github.com/MongoCamp/mongocamp-nuxt/commit/dcd71e4))
- **server:** Extended JSON, error model, CORS and pagination for the Nitro server ([b18d484](https://github.com/MongoCamp/mongocamp-nuxt/commit/b18d484))
- **server:** Authentication, token cache, grants and the Auth/Admin routes for the Nitro server ([d028a36](https://github.com/MongoCamp/mongocamp-nuxt/commit/d028a36))
- **server:** Lucene query parser and converter to MongoDB filters for the Nitro server ([1ddc411](https://github.com/MongoCamp/mongocamp-nuxt/commit/1ddc411))
- **server:** Database and collection routes with schema analysis for the Nitro server ([446b535](https://github.com/MongoCamp/mongocamp-nuxt/commit/446b535))
- **server:** Document routes, aggregation with pipeline guard and distinct for the Nitro server ([c2fed26](https://github.com/MongoCamp/mongocamp-nuxt/commit/c2fed26))
- **server:** Streamed document export and import for the Nitro server ([881ccab](https://github.com/MongoCamp/mongocamp-nuxt/commit/881ccab))
- **server:** Index routes for the Nitro server ([5ace8f6](https://github.com/MongoCamp/mongocamp-nuxt/commit/5ace8f6))
- **server:** GridFS bucket and file routes for the Nitro server ([ef57089](https://github.com/MongoCamp/mongocamp-nuxt/commit/ef57089))
- **server:** System, settings and stored configurations for the Nitro server ([798b1dd](https://github.com/MongoCamp/mongocamp-nuxt/commit/798b1dd))
- **server:** Jobs on croner and server events for the Nitro server ([6276764](https://github.com/MongoCamp/mongocamp-nuxt/commit/6276764))
- **server:** Request logging and metrics for the Nitro server ([bb1e32a](https://github.com/MongoCamp/mongocamp-nuxt/commit/bb1e32a))
- **module:** Embedded MongoCamp server on Nitro 3 and h3 2 ([7ec1b57](https://github.com/MongoCamp/mongocamp-nuxt/commit/7ec1b57))
- **server:** Cutover — API docs, OpenAPI route check, Docker image, publishable core ([cdd0506](https://github.com/MongoCamp/mongocamp-nuxt/commit/cdd0506))
- **server:** The server reports itself as mongocamp-nitro-server ([ca053d0](https://github.com/MongoCamp/mongocamp-nuxt/commit/ca053d0))

### 🩹 Fixes

- **server:** Stop the standalone server on SIGTERM and SIGINT ([a7e1d16](https://github.com/MongoCamp/mongocamp-nuxt/commit/a7e1d16))
- **server:** Standalone server reports the version of the main package ([649c953](https://github.com/MongoCamp/mongocamp-nuxt/commit/649c953))
- **release:** Build and publish the server core and the module with pnpm ([a22f5e3](https://github.com/MongoCamp/mongocamp-nuxt/commit/a22f5e3))

### 🏡 Chore

- The core and the standalone server carry the version of the main package ([794cb13](https://github.com/MongoCamp/mongocamp-nuxt/commit/794cb13))
- Release as minor version and publish the server core ([610101b](https://github.com/MongoCamp/mongocamp-nuxt/commit/610101b))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.9.2

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.9.1...v1.9.2)

### 🚀 Enhancements

- Update OpenAPI document version to 1.9.1 and enhance descriptions for user password management and token revocation ([7eabb3f](https://github.com/MongoCamp/mongocamp-nuxt/commit/7eabb3f))

### 🏡 Chore

- Update devDependencies to latest versions ([ead309d](https://github.com/MongoCamp/mongocamp-nuxt/commit/ead309d))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.9.1

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.9.0...v1.9.1)

### 🚀 Enhancements

- Add user and MongoCamp collections management to app.vue and improve session handling ([458d5a6](https://github.com/MongoCamp/mongocamp-nuxt/commit/458d5a6))
- Update OpenAPI document version to 1.9.0 and add new models for system information and capabilities ([d159bd3](https://github.com/MongoCamp/mongocamp-nuxt/commit/d159bd3))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.9.0

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.8.0...v1.9.0)

### 🚀 Enhancements

- Enhance app.vue with user collection management and improved login handling ([65afe8a](https://github.com/MongoCamp/mongocamp-nuxt/commit/65afe8a))

### 🏡 Chore

- Regenerate API client with openapi-generator 7.27.0 ([72b851b](https://github.com/MongoCamp/mongocamp-nuxt/commit/72b851b))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.8.0

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.7.0...v1.8.0)

### 🩹 Fixes

- Update @nuxt/test-utils to version 4.4.0 in package.json ([998661f](https://github.com/MongoCamp/mongocamp-nuxt/commit/998661f))
- Update OpenAPI document version to 1.8.1 and add new fields to IndexCreateRequest and IndexOptionsRequest ([1291be8](https://github.com/MongoCamp/mongocamp-nuxt/commit/1291be8))

### 📖 Documentation

- Add MongoCamp Server information to README.md ([723eb75](https://github.com/MongoCamp/mongocamp-nuxt/commit/723eb75))
- Add Nuxt UI MongoCamp information to README.md ([906b2b8](https://github.com/MongoCamp/mongocamp-nuxt/commit/906b2b8))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.7.0

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.6.3...v1.7.0)

### 🩹 Fixes

- Update OpenAPI document version to 1.7.1 and add new fields to InsertResponse ([8c7bc5b](https://github.com/MongoCamp/mongocamp-nuxt/commit/8c7bc5b))
- Update dependencies to latest versions in package.json ([4fd999c](https://github.com/MongoCamp/mongocamp-nuxt/commit/4fd999c))
- Update release script to use minor versioning for changelog ([a55f3ad](https://github.com/MongoCamp/mongocamp-nuxt/commit/a55f3ad))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.6.3

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.5.2...v1.6.3)

### 🚀 Enhancements

- Add ClusterInformation and ClusterMemberInformation models, update version to 1.6.1 ([0966161](https://github.com/MongoCamp/mongocamp-nuxt/commit/0966161))

### 🩹 Fixes

- Enable refreshToken in mongocamp configuration and update dependencies ([8501e16](https://github.com/MongoCamp/mongocamp-nuxt/commit/8501e16))
- Set playground package type to module to silence MODULE_TYPELESS_PACKAGE_JSON ([7d749e0](https://github.com/MongoCamp/mongocamp-nuxt/commit/7d749e0))
- Update types from string to any in various models and API definitions, bump version to 1.6.3 ([12f71f3](https://github.com/MongoCamp/mongocamp-nuxt/commit/12f71f3))
- Use SystemApi (renamed from InformationApi) after API regeneration ([d9e4f7c](https://github.com/MongoCamp/mongocamp-nuxt/commit/d9e4f7c))
- Bump version to 1.6.2 in package.json ([2756071](https://github.com/MongoCamp/mongocamp-nuxt/commit/2756071))

### ✅ Tests

- Add tests for toMongocampError and auth/user/storage composables ([a9c1890](https://github.com/MongoCamp/mongocamp-nuxt/commit/a9c1890))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.5.2

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.5.1...v1.5.2)

### 💅 Refactors

- Integrate `useMongocampStorage` into `useMongocampUser` for default profile state ([03dc110](https://github.com/MongoCamp/mongocamp-nuxt/commit/03dc110))
- Clean up token and user state handling, add default for `refreshToken` option ([c3a7abc](https://github.com/MongoCamp/mongocamp-nuxt/commit/c3a7abc))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.5.1

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.5.0...v1.5.1)

### 🚀 Enhancements

- Add sessionMaxAge module option for configurable cookie lifespan ([970c7d1](https://github.com/MongoCamp/mongocamp-nuxt/commit/970c7d1))

### 🏡 Chore

- Update release script to use patch version bumps ([662f80d](https://github.com/MongoCamp/mongocamp-nuxt/commit/662f80d))
- Update dependencies in `pnpm-lock.yaml` to latest versions ([0cb767e](https://github.com/MongoCamp/mongocamp-nuxt/commit/0cb767e))
- Fix minor formatting issue with `maxAge` default value in `useMongocampStorage` ([4204574](https://github.com/MongoCamp/mongocamp-nuxt/commit/4204574))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.5.0

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.4.4...v1.5.0)

### 🚀 Enhancements

- Support apiKey module option for server API authentication ([a5fe714](https://github.com/MongoCamp/mongocamp-nuxt/commit/a5fe714))
- Add domain composables, SSR-safe auth, and further hardening ([5b2ca91](https://github.com/MongoCamp/mongocamp-nuxt/commit/5b2ca91))

### 🩹 Fixes

- Correctness issues in client/server REST auth handling ([4a553ab](https://github.com/MongoCamp/mongocamp-nuxt/commit/4a553ab))

### 🏡 Chore

- Update release script to use minor version bumps ([bf63f88](https://github.com/MongoCamp/mongocamp-nuxt/commit/bf63f88))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.4.4

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.4.3...v1.4.4)

### 🩹 Fixes

- Ensure token refresh logic runs only on the client ([5ef759b](https://github.com/MongoCamp/mongocamp-nuxt/commit/5ef759b))

### 🏡 Chore

- Update dependencies in pnpm-lock.yaml and package.json to latest versions ([012dd0b](https://github.com/MongoCamp/mongocamp-nuxt/commit/012dd0b))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.4.3

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.4.2...v1.4.3)

### 💅 Refactors

- Remove unused search function and improve code readability ([3b45bbb](https://github.com/MongoCamp/mongocamp-nuxt/commit/3b45bbb))

### 📖 Documentation

- Update README with latest Node.js LTS version and clarify .env setup ([4846555](https://github.com/MongoCamp/mongocamp-nuxt/commit/4846555))

### 🏡 Chore

- Update dependencies to latest versions in pnpm-lock.yaml ([cf6ec2a](https://github.com/MongoCamp/mongocamp-nuxt/commit/cf6ec2a))

### 🎨 Styles

- Format code for consistency and readability ([f3c74ef](https://github.com/MongoCamp/mongocamp-nuxt/commit/f3c74ef))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.4.2

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.4.1...v1.4.2)

### 🚀 Enhancements

- Implement Mongocamp Server API integration with roles and users endpoints ([7df6ac4](https://github.com/MongoCamp/mongocamp-nuxt/commit/7df6ac4))
- Export models from runtime/api in module.ts ([66da39b](https://github.com/MongoCamp/mongocamp-nuxt/commit/66da39b))

### 🏡 Chore

- Update eslint to version 10.2.1 ([1cd48e2](https://github.com/MongoCamp/mongocamp-nuxt/commit/1cd48e2))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.4.1

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.4.0...v1.4.1)

### 🏡 Chore

- Update release script to use patch versioning ([1251236](https://github.com/MongoCamp/mongocamp-nuxt/commit/1251236))
- Update dependencies to latest versions ([d3c2289](https://github.com/MongoCamp/mongocamp-nuxt/commit/d3c2289))
- Update version to 7.21.0 and refactor API request options methods ([e11b222](https://github.com/MongoCamp/mongocamp-nuxt/commit/e11b222))
- Update release script to remove minor version bump ([9e22e2d](https://github.com/MongoCamp/mongocamp-nuxt/commit/9e22e2d))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.4.0

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.3.0...v1.4.0)

### 🏡 Chore

- Update eslint to version 10.0.1 ([f5ac575](https://github.com/MongoCamp/mongocamp-nuxt/commit/f5ac575))
- Add server imports directory for composables ([091e53a](https://github.com/MongoCamp/mongocamp-nuxt/commit/091e53a))
- Format import statements in module.ts ([1e1202e](https://github.com/MongoCamp/mongocamp-nuxt/commit/1e1202e))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.3.0

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.9...v1.3.0)

### 🏡 Chore

- Export API models from runtime for improved module structure ([71775a3](https://github.com/MongoCamp/mongocamp-nuxt/commit/71775a3))
- Update dependencies for Nuxt and related packages ([903b079](https://github.com/MongoCamp/mongocamp-nuxt/commit/903b079))
- Update package manager version to pnpm@10.30.0 ([470e23c](https://github.com/MongoCamp/mongocamp-nuxt/commit/470e23c))
- Update release script to use minor versioning for changelogen ([d597edb](https://github.com/MongoCamp/mongocamp-nuxt/commit/d597edb))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.2.9

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.8...v1.2.9)

### 🏡 Chore

- Update API endpoints to use dynamic URL paths and improve documentation ([df8415a](https://github.com/MongoCamp/mongocamp-nuxt/commit/df8415a))
- Update dependencies for Nuxt and related packages ([e296bb8](https://github.com/MongoCamp/mongocamp-nuxt/commit/e296bb8))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.2.8

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.7...v1.2.8)

### 🏡 Chore

- Refactor API imports for better organization ([2393b28](https://github.com/MongoCamp/mongocamp-nuxt/commit/2393b28))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.2.7

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.6...v1.2.7)

### 🏡 Chore

- Update Nuxt and dependencies to latest versions ([d2110b2](https://github.com/MongoCamp/mongocamp-nuxt/commit/d2110b2))
- Update Nuxt compatibility version to >=3.16.0 ([a78bdf6](https://github.com/MongoCamp/mongocamp-nuxt/commit/a78bdf6))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.2.6

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.5...v1.2.6)

### 🏡 Chore

- Update nuxt version to 3.17.5 and dependencies to latest ([5f5d614](https://github.com/MongoCamp/mongocamp-nuxt/commit/5f5d614))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.2.5

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.4...v1.2.5)

### 🏡 Chore

- **dependencies:** Update to nuxt 3.16.2 ([fb40bdb](https://github.com/MongoCamp/mongocamp-nuxt/commit/fb40bdb))

### 🤖 CI

- **workflows:** Update ([8e3fcd2](https://github.com/MongoCamp/mongocamp-nuxt/commit/8e3fcd2))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.2.4

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.3...v1.2.4)

### 🏡 Chore

- **dependencies:** Update to nuxt 3.15.4 ([f7c0cb9](https://github.com/MongoCamp/mongocamp-nuxt/commit/f7c0cb9))
- **dependencies:** Update all to latest ([ed6a8e8](https://github.com/MongoCamp/mongocamp-nuxt/commit/ed6a8e8))

### ❤️ Contributors

- Sfxcode ([@sfxcode](https://github.com/sfxcode))

## v1.2.3

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.2...v1.2.3)

### 🏡 Chore

- **Deps:** Update Dependencies ([83dab42](https://github.com/MongoCamp/mongocamp-nuxt/commit/83dab42))
- **REST:** Update to mongocamp API 1.5.10 ([62073a8](https://github.com/MongoCamp/mongocamp-nuxt/commit/62073a8))

### ❤️ Contributors

- Sfxcode ([@sfxcode](http://github.com/sfxcode))

## v1.2.2

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.1...v1.2.2)

### 🏡 Chore

- **Deps:** Update Dependencies ([028dc56](https://github.com/MongoCamp/mongocamp-nuxt/commit/028dc56))
- **REST:** Update to openapi generator 7.7..0 ([bdf1e4a](https://github.com/MongoCamp/mongocamp-nuxt/commit/bdf1e4a))
- **linting:** Fix linting errors and update to latest nuxt eslint ([aeda35b](https://github.com/MongoCamp/mongocamp-nuxt/commit/aeda35b))
- **Deps:** Update Dependencies ([876c7b5](https://github.com/MongoCamp/mongocamp-nuxt/commit/876c7b5))

### ❤️ Contributors

- Sfxcode ([@sfxcode](http://github.com/sfxcode))

## v1.2.1

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.2.0...v1.2.1)

### 🏡 Chore

- **REST:** Generate api with latest codegen ([7c317cb](https://github.com/MongoCamp/mongocamp-nuxt/commit/7c317cb))

### ❤️ Contributors

- Sfxcode ([@sfxcode](http://github.com/sfxcode))

## v1.2.0

[compare changes](https://github.com/MongoCamp/mongocamp-nuxt/compare/v1.0.7...v1.2.0)

### 🚀 Enhancements

- **auth:** Add iAuthentificated method ([061515b](https://github.com/MongoCamp/mongocamp-nuxt/commit/061515b))
- **auth:** Add iAuthentificated method ([467b333](https://github.com/MongoCamp/mongocamp-nuxt/commit/467b333))
- **auth:** Support refresh token ([9a5891f](https://github.com/MongoCamp/mongocamp-nuxt/commit/9a5891f))

### 💅 Refactors

- **search:** Better use of find wrapper ([16b3224](https://github.com/MongoCamp/mongocamp-nuxt/commit/16b3224))
- **search:** Better use of find wrapper ([7d2f321](https://github.com/MongoCamp/mongocamp-nuxt/commit/7d2f321))
- **module:** Use latest ([3b0dcbe](https://github.com/MongoCamp/mongocamp-nuxt/commit/3b0dcbe))

### 🏡 Chore

- **Deps:** Update Dependencies nuxt 3.10.1 ([87dd232](https://github.com/MongoCamp/mongocamp-nuxt/commit/87dd232))
- **REST:** Update to mongocamp API 1.5.8 ([df433e9](https://github.com/MongoCamp/mongocamp-nuxt/commit/df433e9))
- **REST:** Update to mongocamp API 1.5.9 ([14cf10a](https://github.com/MongoCamp/mongocamp-nuxt/commit/14cf10a))
- **linting:** Fix errors and warnings ([e825bf6](https://github.com/MongoCamp/mongocamp-nuxt/commit/e825bf6))

### ❤️ Contributors

- Sfxcode ([@sfxcode](http://github.com/sfxcode))

