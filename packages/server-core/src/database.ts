import type { Db } from 'mongodb'
import { MongoClient } from 'mongodb'
import { ConfigKeys } from './config/definitions'
import type { ConfigStore } from './config/store'

export interface DatabaseOptions {
  /** A full MongoDB connection string. Takes precedence over the `CONNECTION_*` configurations. */
  connectionUri?: string
  /** An existing client, e.g. shared with the host application. It is not closed by the server. */
  client?: MongoClient
}

/** Builds the connection string from `CONNECTION_HOST`, `CONNECTION_PORT`, `CONNECTION_USERNAME`, `CONNECTION_PASSWORD`, `CONNECTION_AUTHDB`. */
export function connectionUriFromConfig(config: ConfigStore): string {
  const host = config.string(ConfigKeys.ConnectionHost)
  const port = config.number(ConfigKeys.ConnectionPort)
  const username = config.optional(ConfigKeys.ConnectionUsername)
  const password = config.optional(ConfigKeys.ConnectionPassword)
  if (username) {
    const credentials = `${encodeURIComponent(username)}:${encodeURIComponent(password ?? '')}@`
    const authSource = encodeURIComponent(config.string(ConfigKeys.ConnectionAuthDb))
    return `mongodb://${credentials}${host}:${port}/?authSource=${authSource}`
  }
  return `mongodb://${host}:${port}`
}

export class MongocampDatabase {
  readonly client: MongoClient
  private readonly ownsClient: boolean

  constructor(private readonly config: ConfigStore, options: DatabaseOptions = {}) {
    this.ownsClient = !options.client
    // the command metrics need the monitoring of the connections from the start
    // 2.11.0: and the spans of the commands of the tracing
    const monitorCommands = (config.boolean(ConfigKeys.MetricsEnabled) && config.boolean(ConfigKeys.MetricsMongoDbCommand)) || config.boolean(ConfigKeys.OtelEnabled)
    this.client = options.client ?? new MongoClient(options.connectionUri ?? connectionUriFromConfig(config), { monitorCommands })
  }

  async connect(): Promise<void> {
    await this.client.connect()
  }

  /** The default database (`CONNECTION_DATABASE`) or a named one. */
  db(name?: string): Db {
    return this.client.db(name ?? this.config.string(ConfigKeys.ConnectionDatabase))
  }

  /** Name of an internal collection, with the `AUTH_PREFIX` (`mc_users`, `mc_roles`, `mc_token_cache`, ...). */
  internalCollectionName(name: string): string {
    return `${this.config.string(ConfigKeys.AuthPrefix)}${name}`
  }

  /** `USERS_READ_HIDE_API_KEY` (2.6.0): the document routes leave out `apiKey` of the users collection too. */
  get hidesUserApiKeys(): boolean {
    return this.config.boolean(ConfigKeys.UsersReadHideApiKey)
  }

  private transactionProbe: Promise<boolean> | undefined

  /**
   * Whether the server has transactions (2.10.0): a replica set or a sharded cluster. A positive answer is kept; a negative one is asked
   * again at the next call (a replica set started later is found without a restart).
   */
  async supportsTransactions(): Promise<boolean> {
    this.transactionProbe ??= this.db().admin().command({ hello: 1 }).then(hello => typeof hello.setName === 'string' || hello.msg === 'isdbgrid', () => false)
    const supported = await this.transactionProbe
    if (!supported) {
      this.transactionProbe = undefined
    }
    return supported
  }

  async close(): Promise<void> {
    if (this.ownsClient) {
      await this.client.close()
    }
  }
}
