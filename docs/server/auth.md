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
