# 4. Behaviours

Orders need more than a schema: who placed it and when, that only its owner sees it, that a delete can be undone, that two tabs do not overwrite each other, and a history. With MongoCamp each of these is one flag in the declaration, and the generic API enforces it. You write no routes.

<<< @/tutorial/app/server/mongocamp/orders.ts{18-25}

The fields the behaviours write are **not** in the schema. They are added to the document type, to the MongoDB validator, and to the fields clients cannot write. An order you read is typed with `createdAt: Date`, `createdBy: string`, `_v: number` and the optional `deletedAt`.

## timestamps

`createdAt` and `updatedAt` on every write; `createdBy: true` adds the user of the request. The values are written by the server: a `createdAt` sent by a client is ignored. Use an object to rename them or nest them (`{ createdAt: 'meta.created' }`).

## owner

The creator owns the order. Reads, counts and live updates of others leave it out, and their updates and deletes answer **404**, as if it did not exist. The owner field is the `createdBy` of `timestamps`. `owner: { read: 'all' }` lets everyone with the read grant see all orders while only the owner changes them. A function decides per user (shared documents).

## versioned

Every write increases `_v`. The typed composable sends the `_v` of the document you read, so a change based on an outdated copy answers **409** with the stored document:

<<< @/tutorial/app/components/OrderList.vue#versioned

Pass `{ retryOnConflict: true }` to `update` to apply your change to the stored version instead.

## softDelete

`remove` sets `deletedAt`. The order disappears from every read, and `restore` brings it back:

<<< @/tutorial/app/components/OrderList.vue#softdelete

Administrators of the collection read deleted orders with `withDeleted: true`. `softDelete: { purgeAfterDays: 30 }` removes them for good later.

## audit

Every write leaves a record with the user, the time, and the document before and after:

<<< @/tutorial/app/components/OrderList.vue#history

For an order that was created, paid, changed, deleted and restored, `history` answers `restore`, `softDelete`, `update`, `update`, `insert`, newest first.

## protectedFields

`total` is protected: clients cannot write it, and a `total` they send is dropped. The next step computes it on the server.

All behaviours and their options: [Declared collections](/server/declared-collections#behaviours).
