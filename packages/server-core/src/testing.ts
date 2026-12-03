import { randomBytes } from 'node:crypto'
import type { Document } from 'mongodb'
import type { Role } from './auth/model'
import type { MongocampCollectionDefinition } from './collections/declarations'
import { collections } from './collections/declarations'
import type { SeedDefinition } from './migrations/seeds'
import { runSeeds } from './migrations/seeds'
import type { ConfigKey } from './config/definitions'
import type { ServerCollection } from './documents/server-collection'
import type { MongocampServer } from './server'
import { createMongocampServer } from './server'

/**
 * Test helpers for applications (2.10.0): `@sfxcode/mongocamp-server-core/testing`.
 *
 *   const server = await createMongocampTestServer({
 *     collections: [orders, customers],
 *     users: [{ id: 'ann', roles: ['editor'] }],
 *     roles: [{ name: 'editor', isAdmin: false, collectionGrants: [{ name: '*', read: true, write: true, administrate: false, grantType: 'COLLECTION' }] }],
 *     seed: { customers: [{ name: 'Ada' }] },
 *   })
 *   const ann = await server.as('ann')
 *   const response = await ann.fetch('/mongodb/collections/orders/documents', { method: 'PUT', body: JSON.stringify({ item: 'book' }) })
 *   await server.close() // drops the database
 *
 * A server of the core on a new database (`mongocamp_test_<random>`) of a running MongoDB (`uri`, else `MONGO_URL`, else localhost),
 * with static users and roles (no `mc_users`), the declarations registered and the seed documents inserted with the driver. Requests go
 * to the core in process (`fetch`), no port is opened. Jobs and the refresh of the configuration are off.
 */

export interface TestUser {
  id: string
  roles?: string[]
  /** Default: a random one (`as(id)` logs in with it). */
  password?: string
}

export interface TestServerOptions {
  /** The MongoDB to use; default `MONGO_URL` or `mongodb://localhost:27017`. */
  uri?: string
  /** The database; default a new random name that `close()` drops. */
  database?: string
  collections?: MongocampCollectionDefinition[]
  /** Users besides the administrator `admin` (all roles of `roles`). */
  users?: TestUser[]
  /** Roles; `admin` (an administrator) is always there. */
  roles?: Role[]
  /** Documents per collection, inserted with the driver after the declarations are registered (no hooks, no behaviours). */
  seed?: Record<string, Document[]>
  /** Seeds (2.11.0, `defineMongocampSeed`): upserted through the API rules as `system` after `seed` (behaviours and validation apply). */
  seeds?: SeedDefinition[]
  /** More configuration of the server. */
  config?: Partial<Record<ConfigKey, unknown>>
  /** Keep the database on `close()` (default: dropped when the name was generated). */
  keepDatabase?: boolean
}

export interface TestClient {
  readonly userId: string
  readonly token: string
  /** A request to the server as this user (bearer token; JSON content type for a text body unless given). The path starts at the API root. */
  fetch: (path: string, init?: RequestInit) => Promise<Response>
  /** The documents of a collection in server code as this user. */
  collection: <T = Record<string, unknown>>(name: string) => ServerCollection<T>
}

export interface TestServer {
  readonly core: MongocampServer
  readonly database: string
  /** The administrator. */
  readonly admin: TestClient
  /** A client of a user of `users` (logged in once, then cached). */
  as: (userId: string) => Promise<TestClient>
  /** Stops the server; drops a generated database. */
  close: () => Promise<void>
}

export const TestAdmin = { id: 'admin', password: 'mongocamp-test-admin' } as const

export async function createMongocampTestServer(options: TestServerOptions = {}): Promise<TestServer> {
  const database = options.database ?? `mongocamp_test_${randomBytes(6).toString('hex')}`
  const roles: Role[] = [{ name: 'admin', isAdmin: true, collectionGrants: [] }, ...(options.roles ?? [])]
  const users = (options.users ?? []).map(user => ({ ...user, password: user.password ?? randomBytes(12).toString('hex') }))
  const core = await createMongocampServer({
    env: {},
    connectionUri: options.uri ?? process.env.MONGO_URL ?? 'mongodb://localhost:27017',
    configRefresh: false,
    jobs: { enabled: false, refresh: false },
    featureSwitches: false,
    config: {
      CONNECTION_DATABASE: database,
      AUTH_HANDLER: 'static',
      AUTH_USERS: JSON.stringify([
        { userId: TestAdmin.id, password: TestAdmin.password, roles: ['admin'] },
        ...users.map(user => ({ userId: user.id, password: user.password, roles: user.roles ?? [] })),
      ]),
      AUTH_ROLES: JSON.stringify(roles),
      ...options.config,
    },
  })
  try {
    if (options.collections !== undefined && options.collections.length > 0) {
      await core.use(collections(options.collections))
    }
    for (const [name, documents] of Object.entries(options.seed ?? {})) {
      if (documents.length > 0) {
        await core.context.database.db().collection(name).insertMany(documents.map(document => ({ ...document })))
      }
    }
    if (options.seeds !== undefined && options.seeds.length > 0) {
      await runSeeds(core.context, options.seeds)
    }
  }
  catch (error) {
    await core.close()
    throw error
  }

  const clientOf = async (userId: string, password: string): Promise<TestClient> => {
    const response = await core.fetch(new Request('http://test/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId, password }) }))
    if (!response.ok) {
      throw new Error(`the test user ${userId} could not log in: ${response.status} ${await response.text()}`)
    }
    const { authToken } = await response.json() as { authToken: string }
    return {
      userId,
      token: authToken,
      fetch: (path, init = {}) => {
        const headers = new Headers(init.headers)
        headers.set('authorization', `Bearer ${authToken}`)
        // JSON for text bodies; FormData and binary bodies bring their own type (2.11.0: uploads)
        if (typeof init.body === 'string' && !headers.has('content-type')) {
          headers.set('content-type', 'application/json')
        }
        return core.fetch(new Request(`http://test${path.startsWith('/') ? path : `/${path}`}`, { ...init, headers }))
      },
      collection: <T>(name: string) => core.collection<T>(name, { user: userId }),
    }
  }
  const clients = new Map<string, Promise<TestClient>>()
  const admin = await clientOf(TestAdmin.id, TestAdmin.password)
  return {
    core,
    database,
    admin,
    as: (userId) => {
      const user = users.find(entry => entry.id === userId)
      if (user === undefined) {
        return userId === TestAdmin.id ? Promise.resolve(admin) : Promise.reject(new Error(`no test user ${userId} (users of createMongocampTestServer)`))
      }
      let client = clients.get(userId)
      if (client === undefined) {
        client = clientOf(user.id, user.password)
        clients.set(userId, client)
      }
      return client
    },
    close: async () => {
      if (options.database === undefined && options.keepDatabase !== true) {
        await core.context.database.db().dropDatabase().catch(() => undefined)
      }
      await core.close()
    },
  }
}
