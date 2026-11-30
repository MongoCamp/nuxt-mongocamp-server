# 9. Server code

The shop gets a checkout: one request that finds the customer by email (or creates it) and places the order. That is a Nitro route, and `useMongocampServerCollection` gives it the same collections with the **same rules as the API**:

<<< @/tutorial/app/server/api/orders.post.ts#route

- `{ user: event }` acts as the caller of the request, with its token, grants and owner rules. `createdBy` is the caller, the before-hook computes the total, the schema validates, and the audit records the order.
- `{ user: 'system' }` acts as an administrator without owner rules, for seeds, jobs and plugins. A user id (`'ann'`) acts as that user.
- The documents are driver values (`ObjectId`, `Date`), typed by the declaration like on the client.
- **Errors:** a `MongocampError` that leaves a route would be a `500`. `toErrorResponse` answers it like the API (`400` with `issues`, `404`, `409`, …), so the client sees the same errors as from the API.

Call it from the page with the token of the session:

```ts
await $fetch('/api/orders', {
  method: 'POST',
  headers: { authorization: `Bearer ${useMongocampStorage().value.token}` },
  body: { name: 'Grace', email: 'grace@example.com', items: [{ product: 'pen', qty: 3, price: 2 }] },
})
```

## When to use the driver instead

`(await useMongocampCore()).context.database.db()` is the plain MongoDB `Db`. It bypasses every rule: no grants, no validation, no behaviours, no hooks. Use it for migrations, bulk repairs and reports over all data, never for work done on behalf of a user.

::: tip Imports in Nitro code
`defineHandler` and `definePlugin` come from `nitro`, the h3 helpers (`readBody`, `getRouterParam`, `HTTPError`) from `nitro/h3`.
:::
