import type { MongocampLogger } from './logger'
import type { AuthService } from './auth/service'
import type { CollectionRegistry } from './collections/declarations'
import type { BucketRegistry } from './gridfs/declarations'
import type { ConfigPersistence } from './config/persistence'
import type { ConfigStore } from './config/store'
import type { DocumentService } from './documents/service'
import type { MongocampDatabase } from './database'
import type { EventBus } from './events/bus'
import type { WriteInterceptors } from './events/interceptors'
import type { Outbox } from './events/outbox'
import type { McpOptions } from './mcp/server'
import type { Webhooks } from './events/webhooks'
import type { JobQueue } from './jobs/queue'
import type { JobScheduler } from './jobs/scheduler'
import type { MigrationRunner } from './migrations/runner'
import type { MongocampMetrics } from './features/metrics'
import type { InfoCache, SystemInfo } from './system/info'

/**
 * The tracing of the server (2.11.0, feature `tracing()`): runs a request in a span (its trace id for the logs) and work of the server
 * (migrations) in spans.
 */
export interface Telemetry {
  request: (request: Request, run: (traceId: string) => Promise<Response>) => Promise<Response>
  span: <T>(name: string, attributes: Record<string, string | number | boolean>, run: () => Promise<T>) => Promise<T>
}

export interface VersionInfo {
  name: string
  version: string
  builtAt: Date
}

/** Everything a route needs. One instance per server. */
export interface MongocampContext {
  config: ConfigStore
  /** The log of the server (option `logger`, `console` by default). */
  logger: MongocampLogger
  database: MongocampDatabase
  version: VersionInfo
  auth: AuthService
  configurations: ConfigPersistence
  events: EventBus
  /** The before-hooks of the document writes (awaited, may change or refuse a write). */
  interceptors: WriteInterceptors
  /** The documents of the collections for one caller, without HTTP (2.4.0): the routes and the server collection use it. */
  documents: DocumentService
  /** The declared collections (`server.use(collections([...]))`), empty without. */
  collections: CollectionRegistry
  /** The declared buckets (2.11.0, `server.use(buckets([...]))`), empty without. */
  buckets: BucketRegistry
  jobs: JobScheduler
  /** The job queue (3.1.0): one-off jobs with retries, claimed by one instance. */
  queue: JobQueue
  /** Outbound webhooks of the document events (3.1.0). */
  webhooks: Webhooks
  /** The outbox of the events of transactions (3.1.0). */
  outbox: Outbox
  /** The MCP endpoint (3.2.0, `server.use(mcp())`); undefined: `/mcp` answers 404. */
  mcp?: McpOptions | undefined
  /** The migrations (2.11.0, `server.use(migrations([...]))`); undefined without. */
  migrations?: MigrationRunner | undefined
  /** The metrics, with `METRICS_ENABLED` only. */
  metrics?: MongocampMetrics | undefined
  /** The answer of `buildInfo`, kept for an hour. */
  systemInfo: InfoCache<SystemInfo>
  /** The tracing (2.11.0, `server.use(tracing())`); undefined without. */
  telemetry?: Telemetry | undefined
  /** The state of the server for the health endpoints (2.11.0): `shuttingDown` once `close()` started. */
  lifecycle: { shuttingDown: boolean }
  /** Stops the process (`DELETE /system`); not set when the server is embedded in an application. */
  shutdown?: ((force: boolean) => void | Promise<void>) | undefined
}
