# Migrating to 3.0

3.0 changes only a few defaults and removes only names that 2.x already deprecated. Each change has a one-line way back, and the upgrade deletes or rewrites no data: a database written by 2.11 starts with 3.0 as it is.

## Breaking changes

| Change | Before (2.x) | After (3.0) | Way back |
| --- | --- | --- | --- |
| `USERS_READ_HIDE_API_KEY` | `false`: document reads of `mc_users` answer `apiKey` | `true`: left out like `password` (the admin user routes keep it) | `USERS_READ_HIDE_API_KEY=false` |
| `validation` of a declaration | `'warn'`: invalid documents are stored and logged | `'error'`: refused with `400`, and the MongoDB validator refuses them from other clients; the start warns about stored invalid documents | `validation: 'warn'` in the declaration |
| `_id` in declared types | only when the schema declared it (`_id: z.instanceof(ObjectId).optional()`) | `InferDocument` always has `_id: ObjectId`, inputs an optional one; a declared `_id` wins (types only) | keep the line in the schema; it still works |
| server `useMongocampApi(event)` | deprecated name of `useMongocampEventApi(event)` (since 2.8) | removed (in server code it matched the browser `useMongocampApi()`) | `useMongocampEventApi(event)` |
| `_`-prefixed files in `server/mongocamp/` | scanned as declarations | ignored, so helpers (`_shared.ts`) can live next to the declarations | rename the file without `_` |
| `JobInformation` (generated client) | `description`, `lastScheduledFireTime`, `nextScheduledFireTime`, `scheduleInformation` optional, while the API answered `null` | required and nullable (`string \| null`, `Date \| null`); the answers are unchanged (types only) | check for `null` instead of `undefined` |
| Whole numbers in collections with `validation: 'error'` | stored as Int32 (the answer of the schema was written) | stored as sent: Int64 for a plain whole number or `$numberLong`, Int32 for `$numberInt`, as in undeclared collections and with `'warn'`; defaults of the schema stay Int32 | send `{ "$numberInt": "3" }` for an Int32 |
| `gnerateNewApiKeyForUser` | deprecated alias of `generateNewApiKeyForUser` (since 2.6) | removed | call `generateNewApiKeyForUser` |
| `*` grants | matched every collection and bucket | do not match the server's own collections and buckets (`AUTH_PREFIX` names such as `mc_users`, `mc_backups`, `system.*`, `.files` / `.chunks`, `.variants`) | a grant that names the collection, or an administrator role |

## Security fixes that can refuse requests that 2.x answered

The [security review for 3.0](/server/access) closed ways around scopes and field rules. Requests that used them now answer `403` or `400`:

- expressions that read a hidden field: `'$$ROOT'`, `'$$ROOT.salary'`, `$getField` in projections and filters; filters of `updateMany` / `deleteMany` on hidden fields;
- `distinct` on anything but a field path (`distinct/$ROOT`);
- `$graphLookup` into a collection with a read scope or hidden fields (`$lookup` and `$unionWith` now read their collection with its scope and without its hidden fields);
- `copy` and `clear` of a collection the caller sees only partly (scopes, rules, `owner`, `tenant`, `softDelete`, `drafts`) need `administrate`;
- dropping, clearing or revoking all links of a declared bucket with `owner` or `access` needs the `administrate` right of the bucket; its `.files` / `.chunks` collections are closed to the document routes (except for administrators);
- `q` when a `search` field is hidden for the caller.

`RATE_LIMIT_REQUESTS` counts by verified user, and requests without valid credentials count for their address (before, any credential header chose the counter, so random keys escaped the limit). Failed logins are counted before the password check.

## Configuration stored by 2.x

A value that an earlier version stored as its default, and that nobody changed (no `changedAt`), now follows the current default. `GET /system/configurations` shows it as `source: 'default'`. The stored document stays as it is, so going back to 2.x finds it unchanged. A value an administrator set (patched) stays as set.

## New names (non-breaking)

| Old | New | Note |
| --- | --- | --- |
| `useMongocampApiCollection(name).update(id, doc)` | `.replace(id, doc)` | `update` stays and still replaces (the typed `useMongocampCollection().update` sets fields) |
| `useMongocampApiCollection(name).updatePartial(id, changes)` | `.patch(id, changes)` | `updatePartial` stays |
| `@sfxcode/mongocamp-client` errors (`MongocampClientError`, an `Error` with the answer's fields) | `MongocampRequestError` | same fields; also a `ResponseError`, and `current` of a version conflict is decoded (`ObjectId`, `Date`) |
| `ResponseError` / `MongocampRequestError` | `MongocampRequestError` from every call | a subclass of `ResponseError`, old `catch` code keeps working; `isMongocampError(e)` |
