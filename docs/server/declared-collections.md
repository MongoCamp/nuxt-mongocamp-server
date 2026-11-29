# Declared Collections

Since 2.3 a collection can be declared with a schema. Any [Standard Schema](https://standardschema.dev) library works: Zod 4, Valibot, ArkType and others. One declaration gives you three things:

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
