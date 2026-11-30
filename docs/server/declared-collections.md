# Declared Collections

Since 2.3 a collection can be declared with a schema and [behaviours](#behaviours). Any [Standard Schema](https://standardschema.dev) library works: Zod 4, Valibot, ArkType and others. One declaration gives you three things:

- **Types**: `useMongocampCollection('orders')` returns typed, decoded documents on the client ([client composables](/guide/client-composables#typed-collections)).
- **Validation**: documents written through the API are checked against the schema. Invalid ones get `400` with the fields in [`issues`](/server/errors#invalid-documents).
- **A MongoDB validator**: the schema becomes a `$jsonSchema` validator of the collection, so documents written by other clients (the shell, other services) are checked too.

Collections without a declaration behave as before.

## Declaring a collection

In a Nuxt application, every file in `server/mongocamp/` declares one collection (default export, `defineMongocampCollection` is auto-imported):

```ts
// server/mongocamp/orders.ts
import { ObjectId } from 'mongodb'
import { z } from 'zod'

export default defineMongocampCollection({
  name: 'orders',
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    customer: z.string().min(1),
    qty: z.int().min(1).default(1),
    status: z.enum(['open', 'done']).default('open'),
    createdAt: z.date(),
  }),
  validation: 'error',
})
```

| Field | Default | Description |
| --- | --- | --- |
| `name` | — | The collection, without database. **Name the file like the collection**: the client types use the file name, and the server warns when they differ. |
| `database` | the default database | Another database. |
| `schema` | — | A Standard Schema of the documents **as they are stored**. |
| `validation` | `'warn'` | `'off'`, `'warn'` or `'error'`, see below. |
| `validator` | converted from `schema` | An explicit `$jsonSchema` validator for MongoDB, for schemas that cannot be converted. |

Layers can declare collections too; a file of the application wins over a layer file with the same name. The directory is the module option [`server.collectionsDir`](/guide/module-options#embedded-server).

With your own host or the [standalone server](/server/standalone#declared-collections), register declarations as a feature:

```ts
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'

await server.use(collections([orders, customers]))
```

## Modes

| Mode | Writes through the API | MongoDB validator |
| --- | --- | --- |
| `off` | not validated | never touched |
| `warn` (default) | validated; invalid documents are logged and written unchanged | `validationAction: 'warn'` (MongoDB logs) |
| `error` | invalid documents are refused with `400` | `validationAction: 'error'` (MongoDB refuses) |

Start with `warn` on a collection that already has data, check the log, then switch to `error`.

## What is validated, and how

The schema validates **full documents**: insert, insert many, import and replace (`PATCH …/documents/{id}`). In `error` mode one invalid document refuses the whole request; the paths of the issues start with its position (`[3].qty`), for an import with its line number.

Operator updates (`PATCH …/{id}/partial`, `many/update`) are checked by the MongoDB validator. Its error has the same shape (`code` 121, `issues`).

A valid document is stored **as the schema returns it**:

- defaults and transforms apply (`qty` becomes `1` when it is missing);
- `_id` stays the one that was sent;
- whole numbers are stored as `int` (or `double` beyond the int32 range), not as `long` like other API writes. The schema always sees numbers: the `Long` values the API decodes are handed over as plain numbers.

::: warning Unknown fields
`z.object` (and Valibot's `object`) drop fields that are not in the schema, so they are not stored. Use `z.looseObject` to keep them. The trade-off: the TypeScript type then allows any field name, so a misspelled field is no longer a type error.
:::

Validation runs after every [before-hook](/extensions/events#before-hooks) that changes the document, so fields added by a hook (`createdBy`) must be in the schema.

## Behaviours

Since 2.3 a declaration switches behaviours on with one flag each, with defaults that need nothing else; an options object renames fields (dot paths for nested ones). The fields a behaviour writes are added to the document type and to the MongoDB validator; the schema must not declare them, and clients cannot write them.

```ts
export default defineMongocampCollection({
  name: 'orders',
  schema,
  timestamps: true, // createdAt, updatedAt
  owner: true, // only the creator writes; reads: 'own' (default), 'all' or a function
  softDelete: true, // deletedAt instead of removing
  versioned: true, // _v, an outdated write answers 409
  audit: true, // before and after of every write, kept 365 days
  protectedFields: ['approved'], // only server code writes them
})
```

### timestamps

| Option | Default | Description |
| --- | --- | --- |
| `createdAt`, `updatedAt` | `createdAt`, `updatedAt` | the creation and change time |
| `createdBy`, `updatedBy` | not written | `true` or a path: the user of the request |

`timestamps: true` is the Mongoose behaviour. Nested paths keep the metadata together:

```ts
timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy', updatedBy: 'metaData.updatedBy' }
```

The creation values are written once and stay on every later write (also a replace). A schema object that a behaviour writes into (`metaData` above) exists on every document, so its own fields must be optional — a required field there is refused when the collection is declared.

### owner

Per-document access without writing routes: the creator owns the document; the owner field is the `createdBy` of `timestamps` when set, else `owner`.

| Option | Default | Description |
| --- | --- | --- |
| `read` | `'own'` | `'own'`: only the owner reads; `'all'`: everybody with the read grant; a function `({ user, collectionName }) => filter` |
| `field` | `createdBy` of timestamps, else `owner` | the field with the user id |
| `adminBypass` | `true` | administrators read and write every document |

Only the owner updates, replaces, deletes and restores. A document of someone else answers **404**, like a missing one, so nobody learns which ids exist; a write of many documents counts it as not matched. The collection grants still apply first: owner rules narrow them, never widen them.

```ts
// own documents and the ones shared with the user
owner: { read: ({ user }) => ({ $or: [{ owner: user.userId }, { sharedWith: user.userId }] }) }
```

Documents stored before the behaviour have no owner: only administrators can change them until the field is set (a migration script with the driver).

### softDelete

A delete sets `deletedAt` (with `timestamps` also the change time) instead of removing the document. Every read hides deleted documents — lists, counts, exports, aggregations, live updates — and writes cannot reach them.

| | |
| --- | --- |
| `withDeleted=true` | on the read routes, for administrators of the collection (`403` for others): deleted documents too |
| `POST …/documents/{id}/restore` | removes the mark (write grant); `restore(id)` in the client |
| `purgeAfterDays` | removes deleted documents for good after that many days (a TTL index, kept in sync with the option) |
| `field` | default `deletedAt` |

A unique index declared in [`indexes`](#indexes) ignores deleted documents by itself (partial on `{ deletedAt: null }`), so a deleted value can be used again; a unique index made by hand needs that partial filter too (`$exists: false` is not allowed in partial indexes).

### versioned

| Option | Default | Description |
| --- | --- | --- |
| `mode` | `'counter'` | `'counter'`: a number `_v`, increased by every write; `'timestamp'`: the `updatedAt` of `timestamps` is the version (no extra field) |
| `field` | `_v` | the counter field |
| `required` | `false` | a replace or partial update without version answers `428` |

A replace or partial update that sends the version of the document it is based on only succeeds when the document still has it — checked in the same write. Otherwise the answer is **409** (code `4092`) with the stored document in `current`, to show or merge. Without version the last write wins. The [typed composable](/guide/client-composables#versions-and-conflicts) sends the version by itself.

### audit

Every write leaves a record in `<AUTH_PREFIX>audit` (`mc_audit`): the operation (`insert`, `replace`, `update`, `delete`, `softDelete`, `restore`), the user, the time and the document before and after. `retentionDays` (default 365) decides how long a record is kept. A write of many documents records up to 10,000 of them and one summary record; an import records the ids only. Records are written after the answer (best effort, like the events).

`GET …/documents/{id}/history` answers the records of a document to the users who can read it (administrators also of deleted documents), `GET /mongodb/collections/{name}/history` the records of the collection to its administrators (`since`, `operation`). In the client: `history(id)`.

### protectedFields

Fields that clients cannot write — inserts and updates drop them, a replace keeps the stored value. Server code can: before-hooks and Nitro plugins (they run after the guard), and writes with the driver (`useMongocampCore()`, scripts).

### Example: ownership

An app where every user keeps their own notes and can share them, a change of someone else is not overwritten, and only server code sets `approved`:

```ts
// server/mongocamp/notes.ts
import { ObjectId } from 'mongodb'
import { z } from 'zod'

export default defineMongocampCollection({
  name: 'notes',
  schema: z.object({
    _id: z.instanceof(ObjectId).optional(),
    text: z.string(),
    sharedWith: z.array(z.string()).default([]),
    approved: z.boolean().optional(),
    metaData: z.object({ tags: z.array(z.string()).optional() }).optional(),
  }),
  validation: 'error',
  timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy', updatedBy: 'metaData.updatedBy' },
  owner: { read: ({ user }) => ({ $or: [{ 'metaData.createdBy': user.userId }, { sharedWith: user.userId }] }) },
  versioned: { mode: 'timestamp' },
  protectedFields: ['approved'],
})
```

```ts
// server/plugins/notes.ts: rules beyond the behaviours stay before-hooks
import { MongocampError } from '@sfxcode/mongocamp-server-core'
import { definePlugin } from 'nitro'

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('mongocamp:document:beforeInsert', ({ collectionName, documents }) => {
    if (collectionName === 'notes' && documents.length > 50) {
      throw MongocampError.badRequest('at most 50 notes at once')
    }
  })
})
```

Without the behaviours this needs proxy routes in the app that set the metadata, scope every read, check the owner on every write, compare the update time for lost updates and remove protected fields — with the behaviours the generic API does it. Field visibility per reader (others see only some fields), cascading deletes and replay-safe inserts with client-chosen ids stay app code (before-hooks).

## The MongoDB validator

When the declarations are registered, each collection that is not `off` gets its validator:

- a missing collection is created with it;
- an existing one is changed (`collMod`) only when validator, level or action differ, so the second instance of an application changes nothing;
- the level is `moderate`: stored documents that do not match can still be updated;
- a failure (no `collMod` right, a view) is logged and the server starts anyway.

The validator belongs to the declaration. Changing it with `PATCH …/options` works, but the next start replaces it and logs the drift. The validator carries a hash of its content (`[mongocamp …]` in its `description`), so a changed declaration is not reported as drift.

### Conversion

The JSON Schema export of the library ([Standard JSON Schema](https://standardschema.dev)) is converted for MongoDB:

| Schema | `$jsonSchema` |
| --- | --- |
| integer (`z.int()`) | `bsonType: ['int', 'long', 'double']`, `multipleOf: 1` |
| number | `bsonType: ['double', 'int', 'long', 'decimal']` |
| date (`z.date()`, ArkType `Date`) | `bsonType: 'date'` |
| `ObjectId`, `Decimal128`, `Long`, `Binary` instances | `bsonType: 'objectId'`, `'decimal'`, `'long'`, `'binData'` |
| `const` | `enum` |
| `$ref` | inlined (recursive schemas are cut off with a warning) |
| `format`, `default`, `examples`, ... | dropped |
| other keywords MongoDB does not know | dropped, with a warning naming the field |

`_id` is always allowed, also when the schema allows no other fields.

| Library | Validator |
| --- | --- |
| Zod 4 | converted, dates and BSON classes included |
| ArkType 2 | converted, dates and BSON classes included |
| Valibot 1 | no JSON Schema export: no MongoDB validator (warning); set `validator` in the declaration |

### A validator from existing data

`GET /mongodb/collections/{name}/schema/validator` answers a validator made of a sample of the documents: the types per field, nested objects, array items and the fields that are in every document (`requiredThreshold` lowers that share, `sampleSize` and `depth` as for the [schema routes](/server/collections)):

```ts
const { validator, warnings } = await useMongocampApiCollection('orders').suggestValidator({ requiredThreshold: 0.9 })
```

The answer can be used as `validator` of the collection options or of a declaration. It describes the sample: values that the sample did not contain are refused.
