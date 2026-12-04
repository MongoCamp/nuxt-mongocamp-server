import { Double, Int32, Long } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { ConfigStore } from '../src/config/store'
import { buildStats, capabilities, Features, InfoCache, parseBuildInfo, parseReplSetStatus, unsupportedVersionWarning } from '../src/system/info'

// ported from mongocamp-server `tests/MongoDbInfoServiceSuite.scala`, `tests/SystemStatsServiceSuite.scala` and `tests/CapabilitiesServiceSuite.scala`

const seven = { mongoDbVersion: '7.0.5', mongoDbVersionArray: [7, 0, 5, 0] }
const eight = { mongoDbVersion: '8.0.1', mongoDbVersionArray: [8, 0, 1, 0] }

describe('version of the database (MongoDbInfoService)', () => {
  it('parses the answer of buildInfo, a release candidate and an answer without a version', () => {
    expect(parseBuildInfo({ version: '7.0.5', versionArray: [new Int32(7), new Int32(0), new Int32(5), new Int32(0)] })).toEqual(seven)
    expect(parseBuildInfo({ version: '8.0.0-rc1', versionArray: [8, 0, 0, -37] })).toEqual({ mongoDbVersion: '8.0.0-rc1', mongoDbVersionArray: [8, 0, 0, -37] })
    expect(parseBuildInfo({ ok: 1 })).toEqual({ mongoDbVersion: '', mongoDbVersionArray: [] })
  })

  it('warns for a version older than 6.0, not for a supported or unknown one', () => {
    for (const info of [{ mongoDbVersion: '5.0.28', mongoDbVersionArray: [5, 0, 28, 0] }, { mongoDbVersion: '4.4.29', mongoDbVersionArray: [4, 4, 29, 0] }]) {
      const warning = unsupportedVersionWarning(info)
      expect(warning).toContain(info.mongoDbVersion)
      expect(warning).toContain('6.0')
    }
    for (const info of [{ mongoDbVersion: '6.0.0', mongoDbVersionArray: [6, 0, 0, 0] }, seven, eight, { mongoDbVersion: '', mongoDbVersionArray: [] }]) {
      expect(unsupportedVersionWarning(info)).toBeUndefined()
    }
  })

  it('reads once within the duration of the cache and again after it', async () => {
    let reads = 0
    let now = 1000
    let info = seven
    const cache = new InfoCache(async () => {
      reads += 1
      return info
    }, 60_000, () => now)
    expect(await cache.get()).toEqual(seven)
    now += 59_999
    expect(await cache.get()).toEqual(seven)
    expect(reads).toBe(1)
    info = eight
    now += 1
    expect(await cache.get()).toEqual(eight)
    expect(reads).toBe(2)
    cache.clear()
    await cache.get()
    expect(reads).toBe(3)
  })

  it('does not keep a failed read', async () => {
    let reads = 0
    const cache = new InfoCache(async () => {
      reads += 1
      if (reads === 1) {
        throw new Error('database is gone')
      }
      return seven
    }, 60_000)
    await expect(cache.get()).rejects.toThrow('database is gone')
    expect(await cache.get()).toEqual(seven)
    expect(reads).toBe(2)
  })
})

describe('statistics of the database (SystemStatsService)', () => {
  // the host and the version are in the real answer, they must not get into the statistics
  const serverStatus = {
    host: 'db-1.internal:27017',
    version: '7.0.5',
    uptime: new Double(1234.7),
    connections: { current: new Int32(3), available: 800, totalCreated: new Long(10) },
    opcounters: { insert: new Long(1), query: new Long(2), update: new Long(3), delete: new Long(4), getmore: new Long(5), command: new Long(6) },
  }

  it('takes the numbers of the server status, a missing section is null', () => {
    expect(buildStats(serverStatus, undefined, false)).toEqual({
      uptimeSeconds: 1234,
      connections: { current: 3, available: 800, totalCreated: 10 },
      opcounters: { insert: 1, query: 2, update: 3, delete: 4, getmore: 5, command: 6 },
      replicaSet: null,
      partial: false,
    })
    expect(buildStats({ uptime: 5 }, undefined, false)).toEqual({ uptimeSeconds: 5, connections: null, opcounters: null, replicaSet: null, partial: false })
    expect(buildStats(undefined, undefined, true)).toEqual({ uptimeSeconds: null, connections: null, opcounters: null, replicaSet: null, partial: true })
    expect(JSON.stringify(buildStats(serverStatus, undefined, false))).not.toContain('internal')
  })

  it('gives the state of a replica set without the names of the members', () => {
    const state = parseReplSetStatus({
      set: 'rs0',
      myState: 1,
      members: [
        { name: 'db-1.internal:27017', health: new Double(1), stateStr: 'PRIMARY', self: true },
        { name: 'db-2.internal:27017', health: 1, stateStr: 'SECONDARY' },
        { name: 'db-3.internal:27017', health: 0, stateStr: '(not reachable/healthy)' },
      ],
    })
    expect(state).toEqual({ name: 'rs0', state: 'PRIMARY', memberCount: 3, healthyMembers: 2 })
    expect(JSON.stringify(state)).not.toContain('internal')
    expect(parseReplSetStatus({ ok: 1 })).toBeUndefined()
    expect(parseReplSetStatus({ set: 'rs0', members: [{ health: 1, stateStr: 'SECONDARY' }] })).toEqual({ name: 'rs0', state: 'UNKNOWN', memberCount: 1, healthyMembers: 1 })
  })
})

describe('capabilities (CapabilitiesService)', () => {
  it('names every feature once and the features of the server', () => {
    expect(new Set(Features).size).toBe(Features.length)
    for (const feature of ['permissions', 'count', 'export', 'import', 'collectionCopy', 'collectionRename', 'systemInfo', 'systemStats', 'capabilities']) {
      expect(Features).toContain(feature)
    }
  })

  it('gives the limits and the sorted denied stages of the configuration, no major version without a database', async () => {
    const config = new ConfigStore({ env: { AUTH_GRANT_DENIED_STATUS: '500', AGGREGATION_STAGES_DENIED: '["$skip","$limit"]', IMPORT_MAX_BYTES: '2000' } })
    const result = await capabilities(config, '1.2.3', new InfoCache(async () => {
      throw new Error('no database')
    }, 1000))
    expect(result).toEqual({ serverVersion: '1.2.3', mongoDbMajor: null, features: [...Features], limits: { importMaxBytes: 2000, bodyMaxBytes: 67_108_864, pagingMaxRows: 0, exportMaxDocuments: 0, gridfsUploadMaxBytes: 0, grantDeniedStatus: 403, rateLimitLogin: '10/15m', rateLimitRequests: '' }, aggregationStagesDenied: ['$limit', '$skip'] })
    // 2.1.0: 401 only when configured, any other value is the default 403
    const unauthorized = new ConfigStore({ env: { AUTH_GRANT_DENIED_STATUS: '401' } })
    expect((await capabilities(unauthorized, '1', new InfoCache(async () => seven, 1000))).limits.grantDeniedStatus).toBe(401)
    const forbidden = new ConfigStore({ env: { AUTH_GRANT_DENIED_STATUS: '403' } })
    expect((await capabilities(forbidden, '1', new InfoCache(async () => seven, 1000))).limits.grantDeniedStatus).toBe(403)
    expect((await capabilities(forbidden, '1', new InfoCache(async () => seven, 1000))).mongoDbMajor).toBe(7)
  })
})
