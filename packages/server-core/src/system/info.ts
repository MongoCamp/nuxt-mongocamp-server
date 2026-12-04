import { hostname } from 'node:os'
import type { Db, Document } from 'mongodb'
import { Double, Int32, Long, MongoServerError } from 'mongodb'
import type { Schemas } from '../api-types'
import { ConfigKeys } from '../config/definitions'
import type { ConfigStore } from '../config/store'

/**
 * `MongoDbInfoService.scala`, `SystemStatsService.scala`, `CapabilitiesService.scala`: what the database and this server are. Nothing that
 * tells where the database is (host names, addresses) is given.
 */

export type SystemInfo = Schemas['SystemInfo']

/** The oldest major version of MongoDB that is tested and supported. */
export const MinimumSupportedMongoDbMajor = 6

/** The version changes only with an upgrade of the database, so the answer of `buildInfo` is kept for an hour. */
export const InfoCacheMillis = 60 * 60 * 1000

/** The error code of a command that the database user is not allowed to run. */
export const UnauthorizedCode = 13

/** A new feature of the API gets its name here in the same change. */
export const Features = [
  'permissions',
  'count',
  'searchInBody',
  'manyFilter',
  'aggregateFilter',
  'insertManyUnordered',
  'collectionsInfo',
  'collectionsInfoDatabase',
  'fieldsDetail',
  'indexDetails',
  'indexOrderedCreate',
  'collectionRename',
  'collectionCopy',
  'extendedJsonWrite',
  'extendedJsonRead',
  'export',
  'import',
  'systemInfo',
  'systemStats',
  'capabilities',
] as const

function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return value
  }
  if (value instanceof Long || value instanceof Int32 || value instanceof Double) {
    return Number(value.valueOf())
  }
  return undefined
}

function isDocument(value: unknown): value is Document {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The answer of `buildInfo`. */
export function parseBuildInfo(document: Document): SystemInfo {
  const version = typeof document.version === 'string' ? document.version : ''
  const numbers = Array.isArray(document.versionArray) ? document.versionArray.map(numberOf).filter((value): value is number => value !== undefined).map(Math.trunc) : []
  return { mongoDbVersion: version, mongoDbVersionArray: numbers }
}

/** The text of the warning for a version older than the supported minimum, none for a supported or an unknown version. */
export function unsupportedVersionWarning(info: SystemInfo): string | undefined {
  const major = info.mongoDbVersionArray?.[0]
  if (major === undefined || major >= MinimumSupportedMongoDbMajor) {
    return undefined
  }
  return `MongoDB ${info.mongoDbVersion} is not supported, MongoDB ${MinimumSupportedMongoDbMajor}.0 and later is. The server may work, problems with this version are not fixed.`
}

/** Keeps the answer of `read` for `durationMillis`; a failure is not kept, the next call asks again. */
export class InfoCache<T> {
  private cached: { at: number, value: T } | undefined

  constructor(private readonly read: () => Promise<T>, private readonly durationMillis: number, private readonly clock: () => number = Date.now) {}

  async get(): Promise<T> {
    const now = this.clock()
    if (this.cached && now - this.cached.at < this.durationMillis) {
      return this.cached.value
    }
    const value = await this.read()
    this.cached = { at: now, value }
    return value
  }

  clear(): void {
    this.cached = undefined
  }
}

export function buildInfoCache(db: Db): InfoCache<SystemInfo> {
  return new InfoCache(async () => parseBuildInfo(await db.command({ buildInfo: 1 })), InfoCacheMillis)
}

function section(document: Document, name: string): Document | undefined {
  const value = document[name]
  return isDocument(value) ? value : undefined
}

const count = (document: Document, key: string) => Math.trunc(numberOf(document[key]) ?? 0)

/** The numbers of `serverStatus` and the state of the replica set; missing parts are null. */
export function buildStats(serverStatus: Document | undefined, replicaSet: Schemas['ReplicaSetState'] | undefined, partial: boolean): Schemas['SystemStats'] {
  const uptime = serverStatus ? numberOf(serverStatus.uptime) : undefined
  const connections = serverStatus ? section(serverStatus, 'connections') : undefined
  const counters = serverStatus ? section(serverStatus, 'opcounters') : undefined
  return {
    uptimeSeconds: uptime === undefined ? null : Math.trunc(uptime),
    connections: connections ? { current: count(connections, 'current'), available: count(connections, 'available'), totalCreated: count(connections, 'totalCreated') } : null,
    opcounters: counters
      ? { insert: count(counters, 'insert'), query: count(counters, 'query'), update: count(counters, 'update'), delete: count(counters, 'delete'), getmore: count(counters, 'getmore'), command: count(counters, 'command') }
      : null,
    replicaSet: replicaSet ?? null,
    partial,
  } as Schemas['SystemStats']
}

/** The state of the member that answered, the number of members and the healthy ones: no names of the members. */
export function parseReplSetStatus(document: Document): Schemas['ReplicaSetState'] | undefined {
  if (typeof document.set !== 'string') {
    return undefined
  }
  const members = Array.isArray(document.members) ? document.members.filter(isDocument) : []
  const self = members.find(member => member.self === true)
  const state = self && typeof self.stateStr === 'string' ? self.stateStr : 'UNKNOWN'
  const healthy = members.filter(member => numberOf(member.health) === 1).length
  return { name: document.set, state, memberCount: members.length, healthyMembers: healthy }
}

export async function systemStats(admin: Db): Promise<Schemas['SystemStats']> {
  let serverStatus: Document | undefined
  let partial = false
  try {
    serverStatus = await admin.command({ serverStatus: 1 })
  }
  catch (error) {
    if (!(error instanceof MongoServerError) || numberOf(error.code) !== UnauthorizedCode) {
      throw error
    }
    partial = true
  }
  let replicaSet: Schemas['ReplicaSetState'] | undefined
  try {
    replicaSet = parseReplSetStatus(await admin.command({ replSetGetStatus: 1 }))
  }
  catch {
    // no replica set or not allowed
  }
  return buildStats(serverStatus, replicaSet, partial)
}

/** The limits of the configuration; any other status than 403 is 401. */
export function capabilityLimits(config: ConfigStore): Schemas['CapabilityLimits'] {
  return {
    importMaxBytes: config.number(ConfigKeys.ImportMaxBytes),
    // 2.6.0: the limits of 2.5 for every user, 0 is no limit
    bodyMaxBytes: config.number(ConfigKeys.BodyMaxBytes),
    pagingMaxRows: config.number(ConfigKeys.PagingMaxRows),
    exportMaxDocuments: config.number(ConfigKeys.ExportMaxDocuments),
    gridfsUploadMaxBytes: config.number(ConfigKeys.GridfsUploadMaxBytes),
    grantDeniedStatus: config.number(ConfigKeys.AuthGrantDeniedStatus) === 401 ? 401 : 403,
    // 2.11.0: the rate limits (`10/15m`), empty when off
    rateLimitLogin: config.string(ConfigKeys.RateLimitLogin),
    rateLimitRequests: config.string(ConfigKeys.RateLimitRequests),
  }
}

/**
 * The opt-in auth features that are on: `authSessions` (3.0.0); 3.1.0 also the auth flows, so a UI shows only what the server answers:
 * `authRegistration:open` or `authRegistration:invite`, `authRequireVerifiedEmail`, `authPasswordReset`, `authPasswordless`.
 */
export function authFeatures(config: ConfigStore): string[] {
  const features: string[] = []
  if (config.boolean(ConfigKeys.AuthSessions)) {
    features.push('authSessions')
  }
  const registration = config.string(ConfigKeys.AuthRegistration).trim().toLowerCase()
  if (registration === 'open' || registration === 'invite') {
    features.push(`authRegistration:${registration}`)
  }
  if (config.boolean(ConfigKeys.AuthRequireVerifiedEmail)) {
    features.push('authRequireVerifiedEmail')
  }
  if (config.boolean(ConfigKeys.AuthPasswordReset)) {
    features.push('authPasswordReset')
  }
  if (config.boolean(ConfigKeys.AuthPasswordless)) {
    features.push('authPasswordless')
  }
  return features
}

/** Only the major version of MongoDB, the whole version is for administrators; a database that does not answer is no reason to fail. */
export async function capabilities(config: ConfigStore, serverVersion: string, info: InfoCache<SystemInfo>): Promise<Schemas['Capabilities']> {
  let major: number | null
  try {
    major = (await info.get()).mongoDbVersionArray?.[0] ?? null
  }
  catch {
    major = null
  }
  return {
    serverVersion,
    mongoDbMajor: major,
    // 3.0.0: the opt-in features of this server (the client uses the sessions only when they are on)
    features: [...Features, ...authFeatures(config)],
    limits: capabilityLimits(config),
    aggregationStagesDenied: [...config.list(ConfigKeys.AggregationStagesDenied)].sort(),
  } as Schemas['Capabilities']
}

/** One member, this process: the Scala server reported the members of its JGroups cluster. */
export function clusterInformation(): Schemas['ClusterInformation'] {
  const self = { name: `${hostname()}-${process.pid}`, siteMaster: false, siteAddress: false, multicast: false, coordinator: true }
  return { members: [self], coordinator: self }
}
