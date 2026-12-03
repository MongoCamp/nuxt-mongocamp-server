import { randomBytes } from 'node:crypto'
import type { ExtraServer } from './target'
import { loginToken, request, startExtraServer } from './target'

/**
 * An extra server on a database of its own with static users (2.11.0 contract tests): `admin` and the users `ann` and `bob` with read
 * and write on every collection and bucket. `close()` drops the database.
 */
export interface StaticServer extends ExtraServer {
  database: string
  token: (user: 'admin' | 'ann' | 'bob') => Promise<string>
  call: (token: string, method: string, path: string, body?: unknown) => Promise<Response>
}

const passwords = { admin: 'static-admin', ann: 'static-ann', bob: 'static-bob' } as const
const grant = (grantType: string) => ({ name: '*', read: true, write: true, administrate: false, grantType })

export async function startStaticServer(name: string, config: Record<string, unknown> = {}, options: Parameters<typeof startExtraServer>[1] = {}): Promise<StaticServer> {
  const database = `mongocamp_${name}_${randomBytes(3).toString('hex')}`
  const server = await startExtraServer({
    CONNECTION_DATABASE: database,
    AUTH_HANDLER: 'static',
    AUTH_USERS: JSON.stringify(Object.entries(passwords).map(([userId, password]) => ({ userId, password, roles: [userId === 'admin' ? 'admin' : 'user'] }))),
    AUTH_ROLES: JSON.stringify([{ name: 'admin', isAdmin: true, collectionGrants: [] }, { name: 'user', isAdmin: false, collectionGrants: [grant('COLLECTION'), grant('BUCKET')] }]),
    ...config,
  }, { featureSwitches: false, ...options })
  const tokens = new Map<string, Promise<string>>()
  return {
    ...server,
    database,
    token: (user) => {
      let token = tokens.get(user)
      if (token === undefined) {
        token = loginToken({ user, password: passwords[user] }, server.baseUrl)
        tokens.set(user, token)
      }
      return token
    },
    call: (token, method, path, body) => request(path, {
      method,
      headers: { 'authorization': `Bearer ${token}`, ...(typeof body === 'string' || (body !== undefined && !(body instanceof FormData)) ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: body instanceof FormData || typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    }, server.baseUrl),
    close: async () => {
      await server.core.context.database.db().dropDatabase().catch(() => undefined)
      await server.close()
    },
  }
}
