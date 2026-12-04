# Users, Tokens & Grants

See [Authentication](/guide/authentication) for the client side.

## Tokens

`POST /auth/login` issues a signed token (JWT). Its claims are `user` and `isAdmin` (plus `exp`, `iat`, `jti`, `iss`). Roles, grants and the API key are **not** in the token, so its size does not grow with the grants. The server resolves them on every request.

- `GET /auth/token/refresh` issues a new token. The old one stays valid for `AUTH_REFRESH_GRACE_DURATION` (default 60 s) for concurrent requests, then it is revoked. A call with Basic auth or an API key revokes nothing.
- `POST /auth/logout` revokes the token.
- With `AUTH_CACHE_DB` (default) tokens are stored as SHA-256 hashes in `mc_token_cache`. Reading that collection does not give usable tokens.

Changes to a user apply to tokens that were already issued (`mongo` handler):

- A new password revokes all tokens of the user. `PATCH /auth/profile/password` keeps the token used for the call, so the user stays logged in and the other sessions end.
- Deleting a user revokes all of their tokens. A token of a deleted user answers `401`.
- New roles, changed grants and a new API key apply immediately.

## Passwords

Passwords are stored as salted **scrypt** hashes. Hashes of older servers are replaced at the next successful login (see [Migration to 2.0](/migration/to-2.0#users-tokens-and-jobs)). Basic auth remembers a verified password for 60 seconds while the stored hash is unchanged.

## The first administrator

With the `mongo` handler and no users, the server creates the user `admin` (role `adminRole`) with a random password at startup and prints the password to the log.

## Sessions with refresh rotation (3.0, opt-in)

With `AUTH_SESSIONS=true` a login also opens a session: the answer has `refreshExpirationDate` and `sessionId`, and the refresh token is set as an httpOnly cookie (`mongocamp_refresh`, `SameSite=Strict`, for the auth routes only, `Secure` on https). The refresh token is never in an answer for a browser, so a script on the page cannot read it; a client without cookies sends the header `x-mongocamp-refresh-token: body` to get `refreshToken` in the body, and a refresh with the token in its body answers the next one in the body. The access token is the same as without sessions (`AUTH_EXPIRING_DURATION`). Without the setting, nothing changes: no field, no cookie, no route.

| Route | |
| --- | --- |
| `POST /auth/refresh-token` | exchanges the refresh token (body `refreshToken`, or the cookie) for a new access token **and a new refresh token** |
| `GET /auth/sessions` | the active sessions of the user (`userAgent`, `ip`, `lastUsedAt`, `current`) |
| `DELETE /auth/sessions/{id}` | ends one session and its access tokens |
| `DELETE /auth/sessions` | ends all sessions of the user (logout everywhere) |

- A refresh token works once. A token that was exchanged before is a stolen copy: the session and its access tokens are revoked (`401`, code `4014`). The previous token within `AUTH_REFRESH_GRACE_DURATION` is no reuse (two tabs refresh at once): it gets an access token, the refresh token stays the newer one.
- Logout ends the session of its token; a new password ends the other sessions, an administrator's new password, disabling or deleting a user end all of them.
- The database holds the SHA-256 of the refresh tokens (`mc_sessions`, removed a day after they expire). A revoked session ends its access tokens at once on this instance, on others within the 5 minutes of their memory copy.
- `AUTH_SESSION_DURATION` (default `30d`) is the lifetime of a session.
- The Nuxt module uses the cookie for its token refresh when the login answered a session (same origin: the embedded server or a proxy); otherwise it refreshes as in 2.x.

## User fields (3.0)

Besides `userId`, `password`, `apiKey` and `roles`, a user *may* have `email`, `emailVerified`, `displayName`, linked `identities` (OAuth / OIDC) and `disabled`; the server records `lastLoginAt` on each login. Users without these fields work as before, no data migration is needed.

- `email` is unique among the users that have one (stored trimmed and in lower case; a duplicate answers `409`, code `4093`). The unique indexes are partial: only documents with the field are indexed.
- `disabled: true` blocks the user: no login, and its tokens, Basic auth and api key answer `401` (code `4013`). Disabling revokes its tokens.
- `PUT /admin/users` accepts the fields, `PATCH /admin/users/{userId}` changes `email`, `emailVerified`, `displayName` and `disabled` (`null` removes `email` or `displayName`). The profile answers include them when the user has them.
- The static handler reads them from `AUTH_USERS`.

## Permissions

::: warning 3.0: `*` does not reach the server's own collections
A `*` grant (collection, bucket or `*.files`) does not match the internal collections and buckets: names with the `AUTH_PREFIX` (`mc_users`, `mc_roles`, `mc_configuration`, `mc_audit`, the backups bucket `mc_backups`, ...), `system.*`, the `.files` / `.chunks` collections of buckets and the `.variants` buckets of image variants. Only a grant that names them, or an administrator, reaches them. In 2.x a `*` grant did.
:::

`GET /auth/permissions` returns what the logged-in user may do, with the same matching that protects the routes (case-insensitive names, the `*` wildcard, admins may do everything):

```json
[{ "name": "accounts", "read": true, "write": true, "administrate": false }]
```

Without a parameter it lists the collections of the default database with at least one right. `?collection=name` answers exactly that collection, with all flags `false` if the user has no right. The collection lists use the same matching, so a listed collection can be opened.

| Grant | Allows |
| --- | --- |
| `read` | list, get, search, count, aggregate, export, fields/schema |
| `write` | insert, update, delete, import, clear |
| `administrate` | create, drop, rename, change options, indexes |

## Missing grants

A logged-in user without the grant gets `AUTH_GRANT_DENIED_STATUS`: `403` by default (error code `4011`), so the user keeps the session. Set it to `401` for the behaviour before 2.1, where the clients clear the session. A missing or invalid token is always `401`.
