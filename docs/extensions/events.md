# Events

The server publishes typed events on a [hookable](https://github.com/unjs/hookable) bus, the hook system of Nitro and Nuxt. Events are notifications only:

- a listener never changes the answer of a request,
- a failing listener is logged and does not turn a successful request into an error.

## Listening

In a Nuxt app with the embedded server:

```ts
// server/plugins/audit.ts
import { definePlugin } from 'nitro'

export default definePlugin(async () => {
  const core = await useMongocampCore()

  core.events.on('document:update', async (event) => {
    await core.context.database.db().collection('audit').insertOne({
      at: event.eventDate,
      user: event.user.userId,
      collection: event.collectionName,
      before: event.oldValues,
      result: event.updateResponse,
    })
  })
})
```

With your own host:

```ts
import { createMongocampServer } from '@sfxcode/mongocamp-server-core'

const server = await createMongocampServer({
  on: { 'server:started': () => console.log('ready') }, // listeners that must see the start
})

const remove = server.events.on('user:login', event => console.log(event.user.userId))
remove() // unsubscribe
```

`server.events.observe((name, payload) => ...)` sees every event without counting as a listener (e.g. for metrics).

::: tip Cost
Expensive parts of an event, such as the old values of updated documents or the user of an HTTP request, are only read when a listener for that event is registered.
:::

## Event payload

Every event has `id`, `eventDate` and `name`. Events caused by a user carry `user` (`UserInformation`: `userId`, `roles`, ...).

## Event list

| Event | Payload (besides `user`) |
| --- | --- |
| `server:started` | — |
| `http:requestStart` | `requestId`, `httpMethod`, `methodName` (operationId), `uri`, `remoteAddress`, `userId`, ... |
| `http:requestCompleted` | the same plus `durationMillis`, `responseCode` |
| `config:update` | `key`, `newValue`, `oldValue`, `callingMethod` (no `user`) |
| `user:login`, `user:logout` | — |
| `user:create` | `createdUser` |
| `user:delete` | `deletedUser` |
| `user:updatePassword`, `user:updateApiKey` | `changedUserId` |
| `user:updateRoles` | `changedUserId`, `userRoles` |
| `role:create` | `role` |
| `role:update` | `role`, `updateRoleRequest` |
| `role:delete` | `deletedRole` |
| `database:drop` | `databaseName` |
| `collection:create`, `collection:drop`, `collection:clear`, `collection:modify` | `collectionName` |
| `collection:rename`, `collection:copy` | `collectionName`, `newCollectionName` |
| `document:create` | `collectionName`, `insertResponse` |
| `document:update` | `collectionName`, `updateResponse`, `oldValues` |
| `document:delete` | `collectionName`, `deleteResponse`, `oldValues` |
| `bucket:drop`, `bucket:clear` | `bucketName` |
| `file:create` | `bucketName`, `insertResponse` |
| `file:update` | `bucketName`, `updateResponse` |
| `file:delete` | `bucketName`, `deleteResponse` |
| `job:create` | `jobConfig` |
| `job:update` | `jobName`, `jobGroup`, `jobConfig` |
| `job:delete` | `jobName`, `jobGroup` |
| `job:executed` | `jobName`, `jobGroup`, `className`, `durationMillis`, `error?` (no `user`) |

The types are exported as `MongocampEvents` and `MongocampEvent<'document:update'>` from `@sfxcode/mongocamp-server-core`.

## Scope

Events are delivered within the process that handled the request. With several instances, each one sees only its own events. Use a message broker or MongoDB change streams if you need events across instances.
