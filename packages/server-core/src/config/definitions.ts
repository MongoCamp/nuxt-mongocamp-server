import { randomBytes } from 'node:crypto'

/**
 * The configuration keys of the Scala server (`mongocamp-library/.../config/DefaultConfigurations.scala`) with the defaults of its
 * `reference.conf`. The names are the env variable names, so existing deployments keep their environment.
 */

export type ConfigType
  = | 'String'
    | 'Option[String]'
    | 'Long'
    | 'Boolean'
    | 'Duration'
    | 'List[String]'

export interface ConfigDefinition {
  key: string
  type: ConfigType
  /** Default value, already in the internal representation (durations in milliseconds). A function is evaluated once at startup. */
  defaultValue: unknown | (() => unknown)
  /** Persistent configurations live in the configuration collection and can be changed at runtime (phase 11). */
  persistent: boolean
  needsRestartForActivation: boolean
  /**
   * 3.0.0: the defaults of earlier versions (internal representation; a list matches only exactly, in its order). A stored value that
   * equals one of them and that no update set (no `changedAt`) follows the current default: it is answered as `source: 'default'` and the
   * current default is used; the stored document stays as it is.
   */
  previousDefaults?: unknown[]
}

function define(key: string, type: ConfigType, defaultValue: unknown, options: Partial<Pick<ConfigDefinition, 'persistent' | 'needsRestartForActivation' | 'previousDefaults'>> = {}): ConfigDefinition {
  return {
    key,
    type,
    defaultValue,
    persistent: options.persistent ?? true,
    needsRestartForActivation: options.needsRestartForActivation ?? false,
    ...(options.previousDefaults !== undefined ? { previousDefaults: options.previousDefaults } : {}),
  }
}

/**
 * The earlier defaults of `CORS_HEADERS_EXPOSED`, stored at the first start of a database: the Scala server's, the Nitro server's before
 * cursor paging (2.0.0) and the one before `x-export-max-documents` (2.6.0).
 */
export const LegacyCorsHeadersExposed: string[][] = [
  ['Content-Type', 'x-pagination-rows-per-page', 'x-pagination-current-page', 'x-pagination-count-rows', 'x-pagination-count-pages'],
  ['Content-Type', 'x-pagination-rows-per-page', 'x-pagination-current-page', 'x-pagination-count-rows', 'x-pagination-count-pages', 'x-request-id'],
  ['Content-Type', 'x-pagination-rows-per-page', 'x-pagination-current-page', 'x-pagination-count-rows', 'x-pagination-count-pages', 'x-pagination-next', 'x-request-id'],
]

/** 2.7.2: the Scala server's default of `AGGREGATION_STAGES_DENIED`, without `$collStats` and `$indexStats`. */
export const LegacyAggregationStagesDenied: string[][] = [
  ['$function', '$accumulator', '$where', '$out', '$merge', '$currentOp', '$listSessions'],
]

const nonPersistent = { persistent: false, needsRestartForActivation: true }
const restart = { needsRestartForActivation: true }

function randomAlphanumeric(length: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = randomBytes(length)
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('')
}

export const ConfigKeys = {
  ServerInterface: 'SERVER_INTERFACE',
  ServerPort: 'SERVER_PORT',
  AggregationStagesDenied: 'AGGREGATION_STAGES_DENIED',
  // new in 2.5.0: operators that run JavaScript on the database server are refused in the filters, projections and updates of clients
  FilterOperatorsDenied: 'FILTER_OPERATORS_DENIED',
  AuthHandler: 'AUTH_HANDLER',
  AuthSecret: 'AUTH_SECRET',
  AuthApiKeyLength: 'AUTH_APIKEYLENGTH',
  AuthCacheDb: 'AUTH_CACHE_DB',
  AuthExpiringDuration: 'AUTH_EXPIRING_DURATION',
  AuthRefreshGraceDuration: 'AUTH_REFRESH_GRACE_DURATION',
  AuthSessions: 'AUTH_SESSIONS',
  AuthSessionDuration: 'AUTH_SESSION_DURATION',
  AuthRegistration: 'AUTH_REGISTRATION',
  AuthRegistrationRoles: 'AUTH_REGISTRATION_ROLES',
  AuthRequireVerifiedEmail: 'AUTH_REQUIRE_VERIFIED_EMAIL',
  AuthPasswordReset: 'AUTH_PASSWORD_RESET',
  AuthPasswordMinLength: 'AUTH_PASSWORD_MIN_LENGTH',
  AuthAppUrl: 'AUTH_APP_URL',
  AuthVerifyDuration: 'AUTH_VERIFY_DURATION',
  AuthResetDuration: 'AUTH_RESET_DURATION',
  AuthInviteDuration: 'AUTH_INVITE_DURATION',
  AuthPasswordless: 'AUTH_PASSWORDLESS',
  QueueWorker: 'QUEUE_WORKER',
  QueueConcurrency: 'QUEUE_CONCURRENCY',
  QueueLease: 'QUEUE_LEASE',
  QueuePollInterval: 'QUEUE_POLL_INTERVAL',
  QueueKeepDone: 'QUEUE_KEEP_DONE',
  WebhooksAllowPrivate: 'WEBHOOKS_ALLOW_PRIVATE',
  WebhooksDisableAfter: 'WEBHOOKS_DISABLE_AFTER',
  WebhooksTimeout: 'WEBHOOKS_TIMEOUT',
  OutboxInterval: 'OUTBOX_INTERVAL',
  McpMaxRows: 'MCP_MAX_ROWS',
  McpMaxBytes: 'MCP_MAX_BYTES',
  AuthPasswordlessDuration: 'AUTH_PASSWORDLESS_DURATION',
  AuthGrantDeniedStatus: 'AUTH_GRANT_DENIED_STATUS',
  ImportMaxBytes: 'IMPORT_MAX_BYTES',
  WatchMaxStreams: 'WATCH_MAX_STREAMS',
  // new in 2.5.0: limits of a request (0: no limit); the body limit and the queue of a live update are on by default
  BodyMaxBytes: 'BODY_MAX_BYTES',
  PagingMaxRows: 'PAGING_MAX_ROWS',
  ExportMaxDocuments: 'EXPORT_MAX_DOCUMENTS',
  GridfsUploadMaxBytes: 'GRIDFS_UPLOAD_MAX_BYTES',
  WatchQueueMax: 'WATCH_QUEUE_MAX',
  // new in 2.5.0: what the answers of the server show (the `server` header, the messages of unexpected errors) and csv formula escaping
  ServerHeaderEnabled: 'SERVER_HEADER_ENABLED',
  ErrorsExposeInternal: 'ERRORS_EXPOSE_INTERNAL',
  UsersReadHideApiKey: 'USERS_READ_HIDE_API_KEY',
  // 3.2.0: field names that start with `$` or contain `.` at the top level are refused
  DocumentsCheckFieldNames: 'DOCUMENTS_CHECK_FIELD_NAMES',
  ExportCsvEscapeFormulas: 'EXPORT_CSV_ESCAPE_FORMULAS',
  // new in 2.0.0: the time zone of dates without offset in Lucene filters
  FilterTimeZone: 'FILTER_TIME_ZONE',
  // new in 2.0.0: drop what the Scala server left in the database at the start (`system/scala-leftovers.ts`)
  MigrationDropScalaLeftovers: 'MIGRATION_DROP_SCALA_LEFTOVERS',
  // new in 2.1.0: whether this instance runs the jobs on their schedule (not persistent: a stored value would switch every instance)
  JobsEnabled: 'JOBS_ENABLED',
  // new in 2.11.0: what the start does with pending migrations (run, check: refuse to start, off) and whether it upserts the seeds
  MigrationsOnStart: 'MIGRATIONS_ON_START',
  SeedOnStart: 'SEED_ON_START',
  // new in 2.11.0: the longest lifetime of a signed file link
  FileLinkMaxDuration: 'FILE_LINK_MAX_DURATION',
  // new in 2.11.0: OpenTelemetry tracing (feature tracing(); the standalone server switches it on by OTEL_ENABLED)
  OtelEnabled: 'OTEL_ENABLED',
  OtelHashUserId: 'OTEL_HASH_USER_ID',
  // new in 2.11.0: rate limiting, off by default (`10/15m`: count per duration)
  RateLimitLogin: 'RATE_LIMIT_LOGIN',
  RateLimitRequests: 'RATE_LIMIT_REQUESTS',
  RateLimitStore: 'RATE_LIMIT_STORE',
  RateLimitTrustedProxies: 'RATE_LIMIT_TRUSTED_PROXIES',
  ResponseCompression: 'RESPONSE_COMPRESSION',
  // new in 2.11.0: backups (job mongocamp.BackupJob)
  BackupCollections: 'BACKUP_COLLECTIONS',
  BackupDirectory: 'BACKUP_DIRECTORY',
  BackupRetention: 'BACKUP_RETENTION',
  AuthPrefix: 'AUTH_PREFIX',
  AuthBearer: 'AUTH_BEARER',
  AuthBasic: 'AUTH_BASIC',
  AuthToken: 'AUTH_TOKEN',
  AuthUsers: 'AUTH_USERS',
  AuthRoles: 'AUTH_ROLES',
  ConnectionHost: 'CONNECTION_HOST',
  ConnectionPort: 'CONNECTION_PORT',
  ConnectionDatabase: 'CONNECTION_DATABASE',
  ConnectionUsername: 'CONNECTION_USERNAME',
  ConnectionPassword: 'CONNECTION_PASSWORD',
  ConnectionAuthDb: 'CONNECTION_AUTHDB',
  FileHandler: 'FILE_HANDLER',
  FileCacheAge: 'FILE_CACHE_AGE',
  CorsHeadersAllowed: 'CORS_HEADERS_ALLOWED',
  CorsHeadersExposed: 'CORS_HEADERS_EXPOSED',
  CorsOriginsAllowed: 'CORS_ORIGINS_ALLOWED',
  DocsSwagger: 'DOCS_SWAGGER',
  DocsOpenApi: 'DOCS_OPENAPI',
  // `mongocamp-plugin-requestlogging`
  RequestLoggingEnabled: 'REQUESTLOGGING_ENABLED',
  // `mongocamp-plugin-micrometer`: the plugin was on when it was installed, here METRICS_ENABLED switches it on
  MetricsEnabled: 'METRICS_ENABLED',
  MetricsMongoDbDatabase: 'METRICS_MONGODB_DATABASE',
  MetricsMongoDbCollections: 'METRICS_MONGODB_COLLECTIONS',
  MetricsMongoDbConnections: 'METRICS_MONGODB_CONNECTIONS',
  MetricsMongoDbNetwork: 'METRICS_MONGODB_NETWORK',
  MetricsMongoDbOperation: 'METRICS_MONGODB_OPERATION',
  MetricsMongoDbServer: 'METRICS_MONGODB_SERVER',
  MetricsMongoDbCommand: 'METRICS_MONGODB_COMMAND',
  MetricsMongoDbConnectionPool: 'METRICS_MONGODB_CONNECTIONPOOL',
  LoggingMetricsStep: 'LOGGING_METRICS_MONGODB_STEP',
  // 2.1.0: the snapshots of the Node runtime (3.0.0: the alias LOGGING_METRICS_MONGODB_JVM is removed)
  LoggingMetricsRuntime: 'LOGGING_METRICS_MONGODB_RUNTIME',
  LoggingMetricsSystem: 'LOGGING_METRICS_MONGODB_SYSTEM',
  LoggingMetricsMongo: 'LOGGING_METRICS_MONGODB_MONGO',
  LoggingMetricsEvent: 'LOGGING_METRICS_MONGODB_EVENT',
} as const

export type ConfigKey = typeof ConfigKeys[keyof typeof ConfigKeys]

const K = ConfigKeys

export const configDefinitions: ConfigDefinition[] = [
  // not persistent: needed before the database is reachable, or secrets that must not be stored
  define(K.ConnectionHost, 'String', 'localhost', nonPersistent),
  define(K.ConnectionPort, 'Long', 27017, nonPersistent),
  define(K.ConnectionDatabase, 'String', 'mongocamp', nonPersistent),
  define(K.ConnectionUsername, 'Option[String]', undefined, nonPersistent),
  define(K.ConnectionPassword, 'Option[String]', undefined, nonPersistent),
  define(K.ConnectionAuthDb, 'String', 'admin', nonPersistent),
  define(K.AuthPrefix, 'String', 'mc_', nonPersistent),
  define(K.AuthUsers, 'List[String]', ['{}'], nonPersistent),
  define(K.AuthRoles, 'List[String]', ['{}'], nonPersistent),

  // persistent
  define(K.ServerInterface, 'String', '0.0.0.0', restart),
  define(K.ServerPort, 'Long', 8080, restart),
  define(K.AggregationStagesDenied, 'List[String]', ['$function', '$accumulator', '$where', '$out', '$merge', '$currentOp', '$listSessions', '$collStats', '$indexStats'], { previousDefaults: LegacyAggregationStagesDenied }),
  define(K.FilterOperatorsDenied, 'List[String]', ['$where', '$function', '$accumulator']),
  define(K.AuthHandler, 'String', 'mongo', restart),
  // the Scala server registers a random secret (not the `secret_key` of reference.conf); it is persisted, so it survives restarts
  define(K.AuthSecret, 'String', () => randomAlphanumeric(32)),
  define(K.AuthApiKeyLength, 'Long', 32),
  define(K.AuthCacheDb, 'Boolean', true),
  define(K.AuthExpiringDuration, 'Duration', 6 * 3_600_000),
  define(K.AuthRefreshGraceDuration, 'Duration', 60_000),
  // 3.0.0: opt-in sessions with rotating refresh tokens (auth/sessions.ts); off: login and refresh as in 2.x
  define(K.AuthSessions, 'Boolean', false, restart),
  define(K.AuthSessionDuration, 'Duration', 30 * 86_400_000),
  // 3.0.0 (plan 12 phase 24): self-registration, e-mail verification, password reset (auth/flows); mails through the event auth:mail
  define(K.AuthRegistration, 'String', 'off', restart),
  define(K.AuthRegistrationRoles, 'List[String]', []),
  define(K.AuthRequireVerifiedEmail, 'Boolean', false),
  define(K.AuthPasswordReset, 'Boolean', false, restart),
  define(K.AuthPasswordMinLength, 'Long', 8),
  define(K.AuthAppUrl, 'String', ''),
  define(K.AuthVerifyDuration, 'Duration', 86_400_000),
  define(K.AuthResetDuration, 'Duration', 3_600_000),
  define(K.AuthInviteDuration, 'Duration', 7 * 86_400_000),
  // 3.0.0 (plan 12 phase 25): passwordless login by magic link or 6-digit code (mail through auth:mail)
  define(K.AuthPasswordless, 'Boolean', false, restart),
  // 3.0.0 (plan 12 phase 29): the job queue (jobs/queue.ts); the worker of an instance runs only with handlers
  define(K.QueueWorker, 'Boolean', true),
  define(K.QueueConcurrency, 'Long', 1),
  define(K.QueueLease, 'Duration', 60_000),
  define(K.QueuePollInterval, 'Duration', 1000),
  define(K.QueueKeepDone, 'Duration', 7 * 86_400_000, restart),
  // 3.0.0 (plan 12 phase 30): webhooks (events/webhooks.ts)
  define(K.WebhooksAllowPrivate, 'Boolean', false),
  define(K.WebhooksDisableAfter, 'Long', 10),
  define(K.WebhooksTimeout, 'Duration', 10_000),
  // 3.0.0 (plan 12 phase 31): how old an outbox entry is before another dispatch publishes it (a crash after the commit)
  define(K.OutboxInterval, 'Duration', 30_000, restart),
  // 3.0.0 (plan 12 phase 34): the limits of the answers of the MCP endpoint
  define(K.McpMaxRows, 'Long', 100),
  define(K.McpMaxBytes, 'Long', 100_000),
  define(K.AuthPasswordlessDuration, 'Duration', 15 * 60_000),
  // 2.1.0: 403 by default, a user who only lacks a grant keeps the session (401 clears it in the clients); 401 stays configurable
  // a database created before 2.2.0 kept answering 401 for a missing grant
  define(K.AuthGrantDeniedStatus, 'Long', 403, { previousDefaults: [401] }),
  define(K.ImportMaxBytes, 'Long', 1_073_741_824),
  // 2.3.0: live updates, change streams open at the same time in one instance (each holds a cursor of the database)
  define(K.WatchMaxStreams, 'Long', 100),
  define(K.BodyMaxBytes, 'Long', 67_108_864),
  define(K.PagingMaxRows, 'Long', 0),
  define(K.ExportMaxDocuments, 'Long', 0),
  define(K.GridfsUploadMaxBytes, 'Long', 0),
  define(K.WatchQueueMax, 'Long', 1000),
  define(K.ServerHeaderEnabled, 'Boolean', true),
  define(K.ErrorsExposeInternal, 'Boolean', false),
  // 3.0.0: hidden by default (2.x default false follows when nobody set it; USERS_READ_HIDE_API_KEY=false keeps 2.x)
  define(K.UsersReadHideApiKey, 'Boolean', true, { previousDefaults: [false] }),
  define(K.ExportCsvEscapeFormulas, 'Boolean', false),
  define(K.DocumentsCheckFieldNames, 'Boolean', true),
  define(K.FilterTimeZone, 'String', 'UTC'),
  define(K.MigrationDropScalaLeftovers, 'Boolean', false, nonPersistent),
  define(K.JobsEnabled, 'Boolean', true, nonPersistent),
  define(K.MigrationsOnStart, 'String', 'run', nonPersistent),
  define(K.SeedOnStart, 'Boolean', false, nonPersistent),
  define(K.FileLinkMaxDuration, 'Duration', 7 * 86_400_000),
  define(K.OtelEnabled, 'Boolean', false, nonPersistent),
  define(K.OtelHashUserId, 'Boolean', true, restart),
  // 3.0.0: on by default (2.11: empty, off)
  define(K.RateLimitLogin, 'String', '10/15m', { previousDefaults: [''] }),
  define(K.RateLimitRequests, 'String', ''),
  define(K.RateLimitStore, 'String', 'memory', restart),
  define(K.RateLimitTrustedProxies, 'List[String]', []),
  // 3.0.0: gzip / deflate of JSON and text answers from 1 kB, when the request accepts it; off (a proxy usually compresses)
  define(K.ResponseCompression, 'Boolean', false),
  define(K.BackupCollections, 'List[String]', []),
  define(K.BackupDirectory, 'Option[String]', undefined),
  define(K.BackupRetention, 'Long', 7),
  define(K.AuthBearer, 'Boolean', true, restart),
  define(K.AuthBasic, 'Boolean', true, restart),
  define(K.AuthToken, 'Boolean', true, restart),
  define(K.FileHandler, 'String', 'gridfs', restart),
  define(K.FileCacheAge, 'String', '7776000'),
  define(K.CorsHeadersAllowed, 'List[String]', ['Authorization', 'Content-Type', 'X-Requested-With', 'X-AUTH-APIKEY']),
  define(K.CorsHeadersExposed, 'List[String]', ['Content-Type', 'x-pagination-rows-per-page', 'x-pagination-current-page', 'x-pagination-count-rows', 'x-pagination-count-pages', 'x-pagination-next', 'x-request-id', 'x-export-max-documents'], { previousDefaults: LegacyCorsHeadersExposed }),
  define(K.CorsOriginsAllowed, 'List[String]', ['http://localhost:8080']),
  // the Scala server served the API reference by default
  define(K.DocsSwagger, 'Boolean', false, { ...restart, previousDefaults: [true] }),
  define(K.DocsOpenApi, 'Boolean', true, restart),

  // request logging and metrics (the plugins of the Scala server), all off by default
  define(K.RequestLoggingEnabled, 'Boolean', false, restart),
  define(K.MetricsEnabled, 'Boolean', false, restart),
  define(K.MetricsMongoDbDatabase, 'Boolean', false, restart),
  define(K.MetricsMongoDbCollections, 'List[String]', [], restart),
  define(K.MetricsMongoDbConnections, 'Boolean', false, restart),
  define(K.MetricsMongoDbNetwork, 'Boolean', false, restart),
  define(K.MetricsMongoDbOperation, 'Boolean', false, restart),
  define(K.MetricsMongoDbServer, 'Boolean', false, restart),
  define(K.MetricsMongoDbCommand, 'Boolean', false, restart),
  define(K.MetricsMongoDbConnectionPool, 'Boolean', false, restart),
  define(K.LoggingMetricsStep, 'Duration', 60 * 60_000, restart),
  define(K.LoggingMetricsRuntime, 'Boolean', false, restart),
  define(K.LoggingMetricsSystem, 'Boolean', false, restart),
  define(K.LoggingMetricsMongo, 'Boolean', false, restart),
  define(K.LoggingMetricsEvent, 'Boolean', false, restart),
]
