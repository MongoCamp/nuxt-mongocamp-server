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

Passwords are stored as salted **scrypt** hashes. SHA-256 hashes from the Scala server still verify and are replaced at the next successful login. After that, a Scala server cannot verify the password any more. Basic auth remembers a verified password for 60 seconds while the stored hash is unchanged.

## The first administrator

With the `mongo` handler and no users, the server creates the user `admin` (role `adminRole`) with a random password at startup and prints the password to the log.

## Permissions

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

A logged-in user without the grant gets `AUTH_GRANT_DENIED_STATUS` (default `401`, error code `4011`). The Nuxt client clears its session on `401`, so set the value to `403` to keep such users logged in. A missing or invalid token is always `401`.
