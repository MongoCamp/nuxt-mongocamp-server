# What is MongoCamp?

MongoCamp is a REST API for MongoDB. It adds what a browser application needs on top of a plain database: users, roles and grants per collection, filters as text (Lucene), paging headers, file storage, import and export, and a stable OpenAPI contract.

This repository has three parts:

| Package | What it is |
| --- | --- |
| [`@sfxcode/nuxt-mongocamp-server`](https://www.npmjs.com/package/@sfxcode/nuxt-mongocamp-server) | The **Nuxt module**: a generated OpenAPI client, composables for session auth and server-side API key auth, and optionally the embedded server. |
| [`@sfxcode/mongocamp-server-core`](https://www.npmjs.com/package/@sfxcode/mongocamp-server-core) | The **server core**: the whole API as one web-standard `fetch(Request): Promise<Response>` handler. It is not tied to a framework. |
| `apps/server` (`mongocamp-nitro-server`) | The **standalone server**: the core on Nitro 3, configured by environment variables, shipped as a Docker image. |

## Two ways to use the module

```text
Embedded:   Browser ──▶ Nuxt app (Nitro) ──▶ /api/mongocamp-server/** ──▶ server core ──▶ MongoDB
External:   Browser ──▶ Nuxt app ─────────────────────────────▶ MongoCamp server ──▶ MongoDB
```

- **Embedded server** (`server.enabled: true`): the API runs in the Nitro of your application under a prefix (`/api/mongocamp-server` by default). There is no second application to deploy. During server-side rendering, calls to it are answered in-process.
- **External server**: the module is a client for a MongoCamp server at `url`. That can be the standalone image, or another Nuxt app that embeds the server.

Both modes use the same composables and the same generated client, so you can switch between them by changing configuration only.

## Where it comes from

MongoCamp started as a Scala server ([MongoCamp/mongocamp-server](https://github.com/MongoCamp/mongocamp-server)). The TypeScript core replaced it:

- **1.x** implements the Scala contract exactly (93 operations), so existing clients and databases keep working.
- **2.0** leaves the Scala contract behind where it was slow or surprising: documents as Extended JSON, Lucene boolean rules, 404 for missing resources, and salted password hashes. See [Migration to 2.0](/migration/to-2.0).

The environment variables (`CONNECTION_*`, `AUTH_*`, `CORS_*`, ...) and the collections in the database (`mc_users`, `mc_roles`, `mc_configuration`, ...) are the same as in the Scala server. An existing deployment can therefore point the new server at its database. See [Migration from Scala](/migration/from-scala).

## Companion projects

- [nuxt-ui-mongocamp](https://github.com/sfxcode/nuxt-ui-mongocamp) is an admin UI built on [Nuxt UI](https://ui.nuxt.com) on top of this module.

## Requirements

- Node.js 24 (current LTS)
- Nuxt 4.7 or later, building with **Nitro 3** (the application declares `nitro` as a dependency)
- MongoDB 6.0 or later (CI runs against MongoDB 7)
