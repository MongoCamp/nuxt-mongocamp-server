# Coming from Mongoose

Mongoose is a data modelling library for Node: you define a schema and a model and work with the documents in your server code. MongoCamp starts from a declaration of the collection as well, but it gives you a typed, authenticated HTTP API and live data in the browser, without writing routes.

## Side by side

| Mongoose | MongoCamp |
| --- | --- |
| `new Schema({ ... })` + `model('Order', schema)` | `defineMongocampCollection({ name: 'orders', schema })` in `server/mongocamp/orders.ts`, with any Standard Schema library (Zod, Valibot, ArkType) |
| `InferSchemaType<typeof schema>` | inferred automatically: `useMongocampCollection('orders')` returns typed documents in the browser and in server code |
| schema validators | the schema validates every write of the API (`400` with `issues`), and becomes the `$jsonSchema` validator of MongoDB, which also checks other clients |
| `{ timestamps: true }` | `timestamps: true` (also `createdBy` / `updatedBy` and nested paths) |
| `__v` and `optimisticConcurrency` | `versioned: true`: an outdated write answers `409` with the stored document; the client sends the version by itself |
| soft-delete plugins | `softDelete: true`: hidden from every read, `restore()`, `withDeleted` for administrators, optional purge |
| history and audit plugins | `audit: true`: before and after of every write, `history(id)` |
| `pre('save')`, `pre('findOneAndUpdate')` | before-hooks `mongocamp:document:beforeInsert/Replace/Update/Delete`, in a Nitro plugin |
| query middleware for tenancy | `mongocamp:document:beforeRead` scopes every read and every write target |
| per-document access in your own routes | `owner: true`: only the creator writes, reads `'own'`, `'all'` or your function; foreign documents answer `404` |
| `Model.watch()` on the server | `useMongocampLive('orders')`: a live list in the browser, polling without a replica set |
| `Model.find()` in a route you write | `useMongocampCollection('orders').find({ filter: 'status:open' })` from the component, with users, roles and grants of the server |

## One declaration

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
  }),
  validation: 'error',
  timestamps: { createdBy: true, updatedBy: true },
  owner: { read: 'all' },
  softDelete: true,
  versioned: true,
  audit: true,
})
```

The type of an order now includes `createdAt`, `updatedAt`, `createdBy`, `updatedBy`, `deletedAt?` and `_v`; nobody added them to the schema, and no client can write them.

## In a component

```vue
<script setup lang="ts">
const orders = useMongocampCollection('orders')
const { documents, status } = useMongocampLive('orders', { filter: 'status:open' })

async function finish(order: (typeof documents.value)[number]) {
  try {
    // the version of the order goes with the change
    await orders.update(order, { status: 'done' })
  }
  catch (error) {
    if ((error as MongocampRequestError).isConflict) {
      // someone else changed it: error.current is the stored order
    }
  }
}
</script>

<template>
  <p>{{ status }}</p>
  <ul>
    <li v-for="order in documents" :key="documentId(order)">
      {{ order.customer }} ({{ order.qty }})
      <button v-if="orders.isMine(order)" @click="finish(order)">
        done
      </button>
    </li>
  </ul>
</template>
```

No API route, no fetch wrapper, no type duplicated: the list updates when another user changes an order, and only the creator gets the button.

## What stays different

- **No model objects.** Documents are plain objects; there is no `order.save()`. The composable writes them.
- **No `populate`.** Join collections with an aggregation (`$lookup`) or read the referenced documents with a second `find`.
- **No transactions across requests.** One request is one write; an import of many documents is all or nothing.
- **Schemas describe stored documents.** Values come as MongoDB stores them (`ObjectId`, `Date`, whole numbers); `z.object` drops fields it does not know, use `z.looseObject` to keep them.
- **Live updates need a replica set.** Without one, `useMongocampLive` polls.

See [Declared Collections](/server/declared-collections) for every option.
