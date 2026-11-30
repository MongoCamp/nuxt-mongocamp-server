# 6. Indexes

Declare the indexes with the collection. The server creates them at the start and keeps them in line with the declaration.

One customer per email address:

<<< @/tutorial/app/server/mongocamp/customers.ts{15-16}

The indexes of the order lists, by status and the newest orders of a customer:

<<< @/tutorial/app/server/mongocamp/orders.ts{26-27}

| Form | Index |
| --- | --- |
| `'status'` | `{ status: 1 }` |
| `'-createdAt'` | `{ createdAt: -1 }` |
| `['customerId', '-createdAt']` | `{ customerId: 1, createdAt: -1 }` |
| `{ fields: { email: 1 }, unique: true }` | with options: `unique`, `sparse`, `expireAfterSeconds`, `partialFilterExpression`, `collation`, `name` |

A second customer with the same email now answers **409** with code `11000`. The form of step 3 shows the message.

The behaviours add the indexes they need by themselves:

- `owner` indexes the owner field, because every read of a user filters by it;
- with `softDelete` a unique index ignores deleted documents, so the email of a deleted customer can be used again.

The server manages only **its own** indexes (names starting with `mongocamp_idx_`): it creates them, rebuilds a changed one and drops one you removed from the declaration. Indexes made in the shell are left alone. A failure, such as duplicates for a new unique index, is logged and the server starts anyway.

Check that a list uses an index with `explain` in the shell:

```js
db.orders.find({ createdBy: 'ann', deletedAt: null }).sort({ createdAt: -1 }).explain().queryPlanner.winningPlan
```
