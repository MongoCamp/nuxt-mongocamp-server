# 7. Relations

An order refers to its customer by `_id`. `refs` names the collection of that field:

<<< @/tutorial/app/server/mongocamp/orders.ts{8,28-29}

A read with `expand` replaces the id by the document. In the order list:

<<< @/tutorial/app/components/OrderList.vue#live

<<< @/tutorial/app/components/OrderList.vue#table

`order.customerId` is typed as the customer document, or `null`. `expand` only accepts the declared references, so a typo is a type error.

The rules:

- **Never more than a direct read:** the customer is read with the reader's grants and the read scope of the customers collection (owner, soft delete, your read hooks). A customer the reader cannot read is `null`, not an error.
- **Cost:** one query per expanded field and page (all ids at once), not one per order.
- **Writing back:** `update(order, { status: 'paid' })` with an expanded order sends only `status`. The composable turns expanded references back into ids where it sends them.
- One level only: no expansion inside the customer. Reverse lookups ("the orders of a customer") are a `find` with a filter on `customerId`.

On the REST API: `GET /api/mongocamp-server/mongodb/collections/orders/documents?expand=customerId`.
