# Authentication

The server accepts three kinds of credentials on every secured route. Each one can be switched off by configuration:

| Kind | Header | Setting |
| --- | --- | --- |
| Bearer token (from `POST /auth/login`) | `Authorization: Bearer <token>` | `AUTH_BEARER` |
| API key of a user | `X-AUTH-APIKEY: <key>` | `AUTH_TOKEN` |
| Basic auth | `Authorization: Basic <base64>` | `AUTH_BASIC` |

## Browser sessions

`useMongocampAuth()` logs in with user and password and stores the token and the profile in the cookie `mongocamp-session`. The cookie is `SameSite=Lax`, and `Secure` outside of dev. It is readable during SSR, so pages render as the logged-in user.

```ts
const { login, logout, isLoggedIn, isAuthenticated, userRoles, userGrants } = useMongocampAuth()

const profile = await login('alice', 'secret') // UserProfile: user, isAdmin, roles, grants, apiKey
isLoggedIn.value // true
userRoles.value // ['editor']
await isAuthenticated() // asks the server whether the token is still valid
logout() // revokes the token on the server and clears the cookie
```

- With `refreshToken: true`, a single interval per session calls `GET /auth/token/refresh` every `tokenRefreshInterval` ms and stores the new token. A `401` or `403` on refresh logs out.
- After a refresh the old token stays valid for `AUTH_REFRESH_GRACE_DURATION` (default 60 s), so requests already in flight still succeed.
- Any `401` from any API call clears the session. A `403` (a missing grant) leaves the session alone.

`useMongocampUser()` gives the current profile as a read-only ref, and `useMongocampStorage()` gives the raw cookie ref (`{ token, profile }`).

## Protecting pages

A minimal route middleware:

```ts
// middleware/auth.ts
export default defineNuxtRouteMiddleware((to) => {
  const { isLoggedIn } = useMongocampAuth()
  if (!isLoggedIn.value && to.path !== '/login')
    return navigateTo('/login')
})
```

## Server code with an API key

In server routes, `useMongocampApi(event)` authenticates with the module's `apiKey` option. If no key is set, it uses the token you pass as the second argument:

```ts
// server/api/report.get.ts
import { defineHandler } from 'nitro'

export default defineHandler(async (event) => {
  const { documentApi } = useMongocampApi(event)
  return documentApi.listDocuments({ collectionName: 'orders', filter: 'status:open', rowsPerPage: 100 })
})
```

Create the technical user with an API key once, e.g. in the admin UI or with `PATCH /admin/users/{userId}/apikey`. Then set `NUXT_MONGOCAMP_API_KEY`.

## Users, roles and grants

- **Users** have a password, an optional API key and a list of roles.
- **Roles** carry **grants**: per collection or bucket a `read`, `write` and `administrate` flag. A role can be `isAdmin`, which allows everything.
- Grant names match case-insensitively and support the `*` wildcard.
- `GET /auth/permissions` tells a client what the user may do (see [Users, Tokens & Grants](/server/auth)).

With `AUTH_HANDLER=mongo` (default) users and roles live in `mc_users` and `mc_roles` and are managed through `/admin/*` (`useMongocampApiAdmin()`). With `AUTH_HANDLER=static` they come from `AUTH_USERS` and `AUTH_ROLES`:

```bash
AUTH_HANDLER=static
AUTH_USERS='[{"userId":"admin","password":"secret","roles":["admin"]},{"userId":"reader","password":"secret","roles":["reader"],"apiKey":"key-1"}]'
AUTH_ROLES='[{"name":"admin","isAdmin":true,"collectionGrants":[]},{"name":"reader","isAdmin":false,"collectionGrants":[{"name":"books","read":true,"write":false,"administrate":false,"grantType":"COLLECTION"}]}]'
```

Each entry can be a JSON object or a JSON string holding one (the Scala format). `grantType` is `COLLECTION` (default), `BUCKET` or `BUCKET_META`. Passwords can be plain text or a hash in the new scrypt format.

::: tip Missing grants: 401 or 403
A logged-in user without the grant for a collection gets the status of `AUTH_GRANT_DENIED_STATUS`, which is `401` by default. Because the client clears the session on `401`, set it to `403` to keep such users logged in.
:::
