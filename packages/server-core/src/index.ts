// The entry of @sfxcode/mongocamp-server-core.
//
// Public API: the exports of the first part — creating and embedding the server, configuration, errors, declared collections, the server
// collection, events, hooks, features and jobs. They follow semver.
//
// Building blocks: the second part exports the pieces the server is made of (Extended JSON conversion, Lucene, behaviours, index and
// validator sync, ...). They are exported for advanced integrations and for the Nuxt module, are documented only in the source, and may
// change in a minor release.

// ---------------------------------------------------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------------------------------------------------

// the server
export { createMongocampServer } from './server'
export type { FetchOptions, MongocampServer, MongocampServerOptions } from './server'
export type { MongocampContext, Telemetry, VersionInfo } from './context'
export type { AuthService } from './auth/service'
export { ActAsHeader, KeepTimestampsHeader } from './auth/service'
export { CoreVersion } from './generated/core-version'
export type { MongocampDatabase } from './database'
export type { ConfigPersistence } from './config/persistence'
export type { MongocampMetrics } from './features/metrics'
export type { InfoCache, SystemInfo } from './system/info'
export { consoleLogger } from './logger'
export type { MongocampLogger, RequestLog } from './logger'

// configuration
export { ConfigKeys, configDefinitions } from './config/definitions'
export type { ConfigDefinition, ConfigKey, ConfigType } from './config/definitions'
export { ConfigStore, ConfigurationError } from './config/store'

// errors
export { InternalErrorMessage, MongocampError, toErrorResponse } from './http/errors'
export type { ErrorDescription, ErrorResponseOptions, ValidationIssue } from './http/errors'
export { ErrorCodes } from './http/error-codes'

// declared collections
export { collections, CollectionRegistry, DefaultValidationMode, defineMongocampCollection } from './collections/declarations'
export { declarationInfo } from './collections/declaration-info'
export type { DeclaredCollection, InferDocument, InferDocumentInput, MongocampCollectionDefinition, ReferenceTo, ValidationMode } from './collections/declarations'
// 3.1.0: the DTOs of the API (generated from openapi/docs.yaml), referenced by public signatures
export type { Schemas } from './api-types'
export type { AccessContext, AccessFunction, AccessOperation, AccessRule, AccessRules, AccessRuleSummary, FieldRule, ResolvedAccess, ResolvedFieldRule } from './collections/access'
export type { AuditOptions, BehaviourFlags, OwnerOptions, TenantOf, TenantOptions, ReadScope, ResolvedBehaviours, SoftDeleteOptions, SystemFields, TimestampsOptions, VersionedOptions } from './collections/behaviours'
export type { IndexDeclaration, IndexDirection, IndexOptions, ResolvedIndex } from './collections/indexes'
export type { ExpandedDocument, ExpandHead, ExpandPath, InferRefs, RefDeclaration, RefTargets, ResolvedRef } from './collections/refs'
export type { AuditOperation, AuditRecord } from './collections/audit'
export type { DraftsOptions, DraftStatus } from './collections/drafts'
export type { StandardSchemaV1 } from '@standard-schema/spec'

// the server collection and its users
export { createServerCollection, SystemUser } from './documents/server-collection'
export { runTransaction } from './documents/transaction'
export { defineMongocampView } from './collections/views'
export type { AnyViewDefinition, InferViews, MongocampViewDefinition, ResolvedView, ViewContext } from './collections/views'
export type { MongocampTransaction } from './documents/transaction'
export type { ServerCollection, ServerCollectionOptions, ServerExpanded, ServerCollectionUser, ServerDocumentIdentity, ServerFindOptions, ServerPage } from './documents/server-collection'
export { AuthorizedUser } from './auth/model'
export type { Grant, Role, UserInformation } from './auth/model'

// paging
export { DefaultRowsPerPage, PaginationHeaders } from './http/paging'
export type { PaginationInfo, Paging } from './http/paging'

// events, before-hooks and Nitro hooks
export { EventBus } from './events/bus'
export type { AuthMail, EventListener, EventName, EventTarget, HttpRequestFields, MongocampEvent, MongocampEvents } from './events/bus'
export { WriteInterceptors } from './events/interceptors'
export type { DraftAction, InterceptorBase, InterceptorName, InterceptorStage, InterceptorTarget, ReadOperation, WriteInterceptor, WriteInterceptorPayloads } from './events/interceptors'
export { connectHooks, forwardEventsToHooks, forwardInterceptorsToHooks, HookPrefix } from './events/hooks'
export type { HookSystem, MongocampHooks } from './events/hooks'

// optional features and jobs
export { metrics, migrations, requestLogging, seeds } from './features'
export { tracing } from './features/tracing'
export { BackupJobClass, listBackups, restoreBackup, runBackup } from './jobs/backup'
export type { BackupCollection, BackupManifest, RestoreOptions as BackupRestoreOptions } from './jobs/backup'
export { clientAddress, MemoryRateLimitStore, MongoRateLimitStore, parseRateLimit, RateLimiter } from './http/rate-limit'
export type { RateLimit, RateLimitState, RateLimitStore } from './http/rate-limit'
export type { TracingOptions } from './features/tracing'

// migrations and seeds (2.11.0)
export { defineMongocampMigration } from './migrations/definition'
export type { MigrationContext, MigrationDefinition, ResolvedMigration } from './migrations/definition'
export { MigrationRunner } from './migrations/runner'
export type { MigrationRecord, MigrationState, MigrationStatus, RunnerOptions } from './migrations/runner'
export { migrationStatusJson } from './routes/migrations'
export { defineMongocampSeed, runSeeds } from './migrations/seeds'

// declared buckets, signed links and image variants (2.11.0)
export { BucketRegistry, buckets, defineMongocampBucket } from './gridfs/declarations'
export type { BucketVariants, DeclaredBucket, InferBucketMetadata, MongocampBucketDefinition, VariantFit, VariantFormat, VariantParams } from './gridfs/declarations'
export type { ExpandedFile, FileRefDeclaration, FileTarget } from './collections/refs'
export type { SeedDefinition, SeedResult } from './migrations/seeds'
export type { MongocampFeature } from './features'
export { CleanUpTokenJob, CleanUpTokenJobClass, JobScheduler } from './jobs/scheduler'
// 3.0.0: the MCP endpoint
export { createMcpServer, handleMcp, mcp } from './mcp/server'
export type { McpOptions } from './mcp/server'
// 3.0.0: embeddings
export { backfillEmbeddings, embedDocuments, embeddingText, EmbedJob } from './collections/embedding'
export type { EmbeddingOptions, ResolvedEmbedding } from './collections/embedding'
// 3.0.0: webhooks
export { checkWebhookUrl, isInternalAddress, signature as webhookSignature, verifySignature as verifyWebhookSignature, WebhookEvents, Webhooks, webhooks } from './events/webhooks'
export type { WebhookDefinition, WebhookDelivery, WebhookEvent } from './events/webhooks'
// 3.0.0: the job queue
export { backoffDelay, JobQueue } from './jobs/queue'
export type { Backoff, EnqueueOptions, QueuedJob, QueuedJobState, QueueHandler, QueueJobContext } from './jobs/queue'
export type { JobConfig, JobHandler, JobInformation, JobRun } from './jobs/scheduler'

// the request fields of the wide events (logging)
export { requestFields } from './http/request-fields'
export type { MongocampRequestFields } from './http/request-fields'

// ---------------------------------------------------------------------------------------------------------------------------------------
// Building blocks (may change in a minor release)
// ---------------------------------------------------------------------------------------------------------------------------------------

// Extended JSON and the BSON values of requests and responses
export { decodeAny, parseJson, stringifyJson, TextMarker } from './bson/json'
export { convertFields, convertIdValue, pathIdFilter } from './bson/request'
export { documentToJson, parseExtendedJsonMode } from './bson/response'
export type { ExtendedJsonMode } from './bson/response'

// Lucene filters
export { filterParameter, FilterDefaultField, luceneQueryToFilter, luceneToFilter, LuceneQueryError, parseLuceneQuery } from './lucene'
export type { ConvertOptions, LuceneQuery } from './lucene'

// the behaviours of declared collections, one by one
export { refsOf } from './collections/declarations'
export { BehaviourDefaults, resolveBehaviours, systemFields } from './collections/behaviours'
export { bsonMarkerOptions, toMongoJsonSchema, validatorOf, withSystemFields } from './collections/mongo-jsonschema'
export type { ConversionResult } from './collections/mongo-jsonschema'
export { guardedPaths, stripDocument, stripUpdate } from './collections/protect'
export { combineScopes, readScope, withDeletedOf } from './documents/scope'
export type { ScopeOptions } from './documents/scope'
export { notDeleted, purgeIndexName, restoreUpdate, syncPurgeIndex } from './collections/soft-delete'
export { ownedBy } from './collections/owner'
export { OwnIndexPrefix, resolveIndexes } from './collections/indexes'
export { syncIndexes } from './collections/index-sync'
export type { IndexSyncResult } from './collections/index-sync'
export { MaxExpands, resolveRefs } from './collections/refs'
export { AuditCollection, auditCollectionOf, auditRecords, ensureAuditIndexes } from './collections/audit'
export { applyPatch, DraftFields, workingCopy } from './collections/drafts'
export { tryLock, withLock } from './system/lock'
export { acceptedMimeType, mimeTypeMatches, sniffMimeType } from './gridfs/sniff'
export { createLink, rotateLinkSalt, verifyLink } from './gridfs/links'
export { variantKey, variantStats } from './gridfs/variants'
export type { HeldLock, LockOptions } from './system/lock'
export { versionInDocument, versionInUpdate, withIncrement, withVersion } from './collections/versioned'
export { stampInsert, stampReplace, stampUpdate } from './collections/timestamps'
export type { WriteStamp } from './collections/timestamps'
export { sameValidator, syncValidator, SyncValidationLevel } from './collections/validator-sync'
export type { ValidatorSyncAction, ValidatorSyncResult } from './collections/validator-sync'

// the service behind the document routes and the server collection
export { DocumentService } from './documents/service'
// 3.0.0: hooks in the declaration
export type { DeclarationHookContext, DeclarationHooks } from './collections/hooks'
export type { HookDocument } from './collections/declarations'
