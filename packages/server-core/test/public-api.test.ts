import { describe, expect, expectTypeOf, it } from 'vitest'
import * as core from '../src'
import type { AuthService, ConfigPersistence, ErrorDescription, InfoCache, MongocampContext, MongocampDatabase, MongocampError, MongocampMetrics, SystemInfo, ValidationIssue } from '../src'

// Every type of a public signature can be named by an application: no deep import into the package is needed (checked by `pnpm typecheck`).
describe('the public API of the package', () => {
  it('exports the types of the members of the context and of the errors', () => {
    expectTypeOf<MongocampContext['auth']>().toEqualTypeOf<AuthService>()
    expectTypeOf<MongocampContext['database']>().toEqualTypeOf<MongocampDatabase>()
    expectTypeOf<MongocampContext['configurations']>().toEqualTypeOf<ConfigPersistence>()
    expectTypeOf<MongocampContext['metrics']>().toEqualTypeOf<MongocampMetrics | undefined>()
    expectTypeOf<MongocampContext['systemInfo']>().toEqualTypeOf<InfoCache<SystemInfo>>()
    expectTypeOf<ErrorDescription['issues']>().toEqualTypeOf<ValidationIssue[] | undefined>()
    expectTypeOf<MongocampError['issues']>().toEqualTypeOf<ValidationIssue[] | undefined>()
  })

  it('keeps the runtime exports of 2.4 (non-breaking)', () => {
    // the names of 2.4.0: a removal is a breaking change
    const exported2_4 = ['createMongocampServer', 'consoleLogger', 'requestFields', 'ConfigKeys', 'configDefinitions', 'ConfigStore', 'ConfigurationError', 'MongocampError', 'toErrorResponse', 'ErrorCodes', 'PaginationHeaders', 'DefaultRowsPerPage', 'decodeAny', 'parseJson', 'stringifyJson', 'TextMarker', 'convertFields', 'convertIdValue', 'pathIdFilter', 'documentToJson', 'parseExtendedJsonMode', 'filterParameter', 'FilterDefaultField', 'luceneQueryToFilter', 'luceneToFilter', 'LuceneQueryError', 'parseLuceneQuery', 'EventBus', 'WriteInterceptors', 'CollectionRegistry', 'collections', 'DefaultValidationMode', 'defineMongocampCollection', 'refsOf', 'BehaviourDefaults', 'resolveBehaviours', 'systemFields', 'bsonMarkerOptions', 'toMongoJsonSchema', 'validatorOf', 'withSystemFields', 'guardedPaths', 'stripDocument', 'stripUpdate', 'combineScopes', 'readScope', 'withDeletedOf', 'notDeleted', 'purgeIndexName', 'restoreUpdate', 'syncPurgeIndex', 'ownedBy', 'OwnIndexPrefix', 'resolveIndexes', 'syncIndexes', 'MaxExpands', 'resolveRefs', 'createServerCollection', 'SystemUser', 'AuthorizedUser', 'DocumentService', 'AuditCollection', 'auditCollectionOf', 'auditRecords', 'ensureAuditIndexes', 'versionInDocument', 'versionInUpdate', 'withIncrement', 'withVersion', 'stampInsert', 'stampReplace', 'stampUpdate', 'sameValidator', 'syncValidator', 'SyncValidationLevel', 'connectHooks', 'forwardEventsToHooks', 'forwardInterceptorsToHooks', 'HookPrefix', 'metrics', 'requestLogging', 'CleanUpTokenJob', 'CleanUpTokenJobClass', 'JobScheduler']
    expect(exported2_4.filter(name => !(name in core))).toEqual([])
  })
})
