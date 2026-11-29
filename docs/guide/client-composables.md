# Client Composables

All composables are auto-imported. They work during SSR and in the browser, and they authenticate with the session token of [`useMongocampAuth()`](/guide/authentication).

## `useMongocampApi()`

The generated OpenAPI client: one instance per API group, sharing a configuration (base URL, token, 401 handling).

```ts
const {
  adminApi, applicationApi, authApi, bucketApi, collectionApi, databaseApi,
  documentApi, fileApi, indexApi, systemApi, jobApi,
} = useMongocampApi()

const books = await documentApi.listDocuments({ collectionName: 'books', filter: 'author:Tolkien', rowsPerPage: 50 })
```

Every operation of the [REST API](/api/) is a method here. The composables below are shortcuts for common tasks.

::: tip Embedded server during SSR
With the embedded server the URL is relative (`/api/mongocamp-server`). During SSR these calls go through Nuxt's request fetch and are answered in-process without an HTTP round trip.
:::

## Search

### `useMongocampSearch()`

```ts
const { find, findAll, findByField, mongoFindRequest, findRequest } = useMongocampSearch()

await find('books', 'year:[1950 TO 1960]', 1, ['-year'], ['title', 'year'], 20)
await find('books', 'title:hobb*', 1, undefined, undefined, 20, true) // filterCaseInsensitive
await findAll('books', 2) // page 2 without a filter
await findByField('books', 'isbn', '978-0261103573')
```

`find(collection, filter, page, sort, projection, rowsPerPage, filterCaseInsensitive)`: the filter is a [Lucene query](/server/filters). Sort fields with a leading `-` sort descending. Wildcards match case-sensitively unless `filterCaseInsensitive` is `true`.

### `usePaginatedFind(collection, options)`

Reactive paging around `find`:

```ts
const { documents, page, rowsPerPage, pending, error, load, nextPage, previousPage, goToPage } = usePaginatedFind('books', {
  filter: 'genre:fantasy',
  sort: ['title'],
  projection: ['title', 'author'],
  rowsPerPage: 25,
  filterCaseInsensitive: false,
})

await load()
await nextPage()
```

The documents come as the server sends them (relaxed Extended JSON). `usePaginatedFind<Book>('books')` types them; for decoded documents use [`useMongocampCollection`](#typed-collections).

## Typed collections

### `useMongocampCollection(name)`

Since 2.3. For a [declared collection](/server/declared-collections) the documents are typed by its schema; the documents are decoded from Extended JSON (`ObjectId`, `Date`, `Decimal128` as values) and encoded for the requests:

```ts
// server/mongocamp/orders.ts declares the collection orders
const orders = useMongocampCollection('orders')

const open = await orders.find({ filter: 'status:open', sort: ['-createdAt'], rowsPerPage: 20 }) // Order[]
open[0].createdAt.getFullYear() // a Date

const { documents, countRows, countPages } = await orders.findPage({ page: 2 })
const one = await orders.findById(open[0]._id) // Order | null (null for 404)

await orders.insert({ customer: 'Ada', createdAt: new Date() }) // the input type: qty and status have defaults
await orders.update(one!._id, { status: 'done' }) // Partial<Order>, sent as $set
await orders.replace(one!._id, { customer: 'Ada', qty: 2, createdAt: new Date() })
await orders.remove(one!._id)
```

Ids can be given as text, `ObjectId` or a document with `_id`. Reads are typed with the stored type of the schema (its output), `insert` and `replace` with the type before defaults (its input).

For other collections pass a type, or get plain records:

```ts
const notes = useMongocampCollection<{ text: string }>('notes')
const anything = useMongocampCollection('logs') // Record<string, unknown>
```

Reactive paging, with the counts of the server:

```ts
const { documents, page, countRows, pending, error, load, nextPage } = orders.paginated({ filter: 'status:open', rowsPerPage: 25 })
await load()
```

A failed request throws a `MongocampRequestError`: an `Error` with `status`, `message`, `additionalInfo` and, for a document that is not valid, `issues` (one per field, for forms):

```ts
import type { MongocampRequestError } from '@sfxcode/nuxt-mongocamp-server'

try {
  await orders.insert({ customer: '', createdAt: new Date() })
}
catch (e) {
  for (const issue of (e as MongocampRequestError).issues ?? []) {
    console.log(issue.path, issue.message) // customer  Too small: expected string to have >=1 characters
  }
}
```

With an external server, the module types collections only when `server.collectionsDir` is set. You can also declare the types yourself:

```ts
declare global {
  interface MongocampCollections { orders: Order }
}
```

## Collections and databases

### `useMongocampApiCollection(name)`

```ts
const books = useMongocampApiCollection('books')

await books.insert({ title: 'The Hobbit', year: 1937 })
await books.insertMany([{ title: 'A' }, { title: 'B' }])
await books.update(id, { title: 'The Hobbit', year: 1937 }) // replace
await books.updatePartial(id, { year: 1938 }) // merge
await books.remove(id)
await books.removeMany({ year: { $lt: 1900 } })
await books.aggregate({ pipeline: [{ stage: 'group', value: { _id: '$author', n: { $sum: 1 } } }] })
await books.information(true) // counts, sizes, details
await books.schemaAnalysis()
await books.distinct('author')
await books.clear()
```

### `useMongocampApiCollections()`

`list()`, `listByDatabase(db)`, `listDatabases()`, `databaseInfo(db)`, `databaseInfos()`, `deleteDatabase(db)`.

Collections in other databases are addressed as `database:collection` (e.g. `geodata:locations`) in every collection route.

## Files

### `useMongocampApiFiles()`

GridFS buckets and files: `listBuckets()`, `getBucket(name)`, `clearBucket(name)`, `deleteBucket(name)`, `list(bucket, filter?, sort?, projection?, rowsPerPage?, page?)`, `find(bucket, mongoFindRequest, rowsPerPage?, page?)`, `info(bucket, id)`, `download(bucket, id)`, `upload(bucket, blob, metaData, fileName?)`, `update(bucket, id, request)`, `remove(bucket, id)`.

## Jobs

### `useMongocampApiJobs()`

`list()`, `listAvailable()` (the handler classes), `register(config)`, `update(group, name, config)`, `remove(group, name)`, `execute(group, name)`. See [Jobs](/extensions/jobs).

## Administration

### `useMongocampApiAdmin()`

Users: `listUsers`, `getUser`, `addUser`, `deleteUser`, `updatePasswordForUser`, `updateRolesForUser`, `generateNewApiKeyForUser`.
Roles: `listRoles`, `getRole`, `addRole`, `updateRole`, `deleteRole`.

## Session and configuration

| Composable | Purpose |
| --- | --- |
| `useMongocampAuth()` | Login, logout, `isLoggedIn`, `userRoles`, `userGrants`, token refresh. See [Authentication](/guide/authentication). |
| `useMongocampUser()` | The current user profile (read-only). |
| `useMongocampStorage()` | The session cookie `{ token, profile }`. |
| `useMongocampUrl()` | The configured base URL. |

## Errors

The generated client rejects with a `ResponseError` for every status ≥ 400. The server describes the error in headers and body:

```ts
import { ResponseError } from '@sfxcode/nuxt-mongocamp-server/api'

try {
  await documentApi.getDocument({ collectionName: 'books', documentId: 'missing' })
}
catch (e) {
  if (e instanceof ResponseError) {
    e.response.status // 404
    e.response.headers.get('x-error-code')
    e.response.headers.get('x-error-message')
  }
}
```

See [Errors](/server/errors) for the codes. [`useMongocampCollection`](#typed-collections) throws errors with status, message and `issues` already read.
