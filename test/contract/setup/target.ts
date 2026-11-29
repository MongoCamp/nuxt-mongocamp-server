import type { Db } from 'mongodb'
import { MongoClient } from 'mongodb'
import type { Server } from 'srvx'
import { serve } from 'srvx'
import { inject } from 'vitest'
import type { ConfigKey, MongocampServer, MongocampServerOptions } from '@sfxcode/mongocamp-server-core'
import { createMongocampServer } from '@sfxcode/mongocamp-server-core'
import { Configuration } from '../../../src/runtime/api'
import { createMongocampApis } from '../../../src/runtime/utils/createMongocampApis'

export function target() {
  return inject('contractTarget')
}

/** True when the suite runs against the in-process server (tests that need direct database access or own servers run only then). */
export function isInProcess(): boolean {
  return target().mongoUrl !== undefined
}

/** The generated client of the module, so every contract test also proves that the client keeps working. */
export function apis(credentials: { accessToken?: string, apiKey?: string } = {}, baseUrl = target().baseUrl) {
  return createMongocampApis(new Configuration({
    basePath: baseUrl,
    accessToken: credentials.accessToken ? () => credentials.accessToken! : undefined,
    apiKey: credentials.apiKey ? () => credentials.apiKey! : undefined,
  }))
}

/** Raw request against the target, for status codes and headers. */
export function request(path: string, init: RequestInit = {}, baseUrl = target().baseUrl): Promise<Response> {
  return fetch(`${baseUrl}${path}`, init)
}

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` }
}

export async function loginToken(user: { user: string, password: string } = target().admin, baseUrl = target().baseUrl): Promise<string> {
  const result = await apis({}, baseUrl).authApi.login({ login: { userId: user.user, password: user.password } })
  return result.authToken
}

export interface ExtraServer {
  baseUrl: string
  core: MongocampServer
  close: () => Promise<void>
}

/**
 * A second server on the database of the in-process target with its own configuration (e.g. `AUTH_REFRESH_GRACE_DURATION`). Tokens are
 * shared through the token collection, like between instances of a cluster.
 */
export async function startExtraServer(config: Partial<Record<ConfigKey, unknown>>, options: Pick<MongocampServerOptions, 'shutdown' | 'on' | 'intercept' | 'jobs' | 'logger' | 'featureSwitches' | 'connectionUri'> = {}): Promise<ExtraServer> {
  const { mongoUrl, database } = target()
  if (!mongoUrl || !database) {
    throw new Error('extra servers need the in-process target')
  }
  const core = await createMongocampServer({ env: {}, connectionUri: mongoUrl, configRefresh: false, jobs: { enabled: false, refresh: false }, ...options, config: { CONNECTION_DATABASE: database, ...config } })
  const http: Server = serve({ fetch: core.fetch, port: 0, hostname: '127.0.0.1', silent: true })
  await http.ready()
  return {
    baseUrl: http.url!.replace(/\/$/, ''),
    core,
    close: async () => {
      await http.close(true)
      await core.close()
    },
  }
}

/**
 * Direct access to the databases of the in-process target (default database and the `geodata` database), for preparing data that
 * the routes of later phases will write. The client is closed after `body`.
 */
export async function withDatabase<T>(body: (db: Db, geodata: Db) => Promise<T>): Promise<T> {
  const { mongoUrl, database, geodataDatabase } = target()
  if (!mongoUrl || !database) {
    throw new Error('direct database access needs the in-process target')
  }
  const client = new MongoClient(mongoUrl)
  try {
    return await body(client.db(database), client.db(geodataDatabase))
  }
  finally {
    await client.close()
  }
}

/** The full name of a collection in the `geodata` database (`geodata:locations` in mongocamp-server). */
export function geodata(collection: string): string {
  return `${target().geodataDatabase}:${collection}`
}
