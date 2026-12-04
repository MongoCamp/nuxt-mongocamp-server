import { randomBytes } from 'node:crypto'
import { Int32, Long } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ConfigKeys, configDefinitions } from '../src/config/definitions'
import { ConfigPersistence, fromStored, LegacyAggregationStagesDenied, LegacyCorsHeadersExposed, LegacyDefaults, SecretMask, toStored, valueForUpdate } from '../src/config/persistence'
import { ConfigStore } from '../src/config/store'
import { MongocampDatabase } from '../src/database'
import { MongocampError } from '../src/http/errors'

// the parts of mongocamp-server `service/ConfigSuite.scala` that still apply (the types of the TypeScript server are fixed per key),
// and the collection `mc_configuration` of `ConfigurationRead.scala`

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const databaseName = `mongocamp_unit_${randomBytes(4).toString('hex')}`
const connections: MongocampDatabase[] = []

async function instance(env: Record<string, string> = {}): Promise<{ config: ConfigStore, persistence: ConfigPersistence }> {
  const config = new ConfigStore({ env: { CONNECTION_DATABASE: databaseName, ...env } })
  const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
  await database.connect()
  connections.push(database)
  const persistence = new ConfigPersistence(database, config)
  await persistence.initialize(false)
  return { config, persistence }
}

let first: Awaited<ReturnType<typeof instance>>

beforeAll(async () => {
  first = await instance()
})

afterAll(async () => {
  await connections[0]?.db().dropDatabase()
  await Promise.all(connections.map(connection => connection.close()))
})

describe('stored values (ConfigSuite)', () => {
  it('reads the values of the Scala server: numbers as Int32 / Int64, durations as text', () => {
    expect(fromStored('Long', new Int32(21))).toBe(21)
    expect(fromStored('Long', new Long(21))).toBe(21)
    expect(fromStored('Long', 'x')).toBeUndefined()
    expect(fromStored('Duration', '6h')).toBe(21_600_000)
    expect(fromStored('Duration', '1 second')).toBe(1000)
    expect(fromStored('List[String]', ['List', 'super'])).toEqual(['List', 'super'])
    expect(fromStored('List[String]', null)).toEqual([])
    expect(fromStored('Boolean', true)).toBe(true)
    expect(fromStored('Option[String]', null)).toBeUndefined()
  })

  it('stores durations as text like Scala', () => {
    expect(toStored('Duration', 1000)).toBe('1 second')
    expect(toStored('Duration', 180_000)).toBe('3 minutes')
    expect(toStored('Long', 21)).toBe(21)
    expect(toStored('Option[String]', undefined)).toBeNull()
  })

  it('checks the value of an update against the type, text is read like an env value', () => {
    const definition = (key: string) => first.config.definition(key)!
    expect(valueForUpdate(definition('AUTH_EXPIRING_DURATION'), '2h')).toBe(7_200_000)
    expect(valueForUpdate(definition('IMPORT_MAX_BYTES'), 2000)).toBe(2000)
    expect(valueForUpdate(definition('IMPORT_MAX_BYTES'), '2000')).toBe(2000)
    expect(valueForUpdate(definition('AUTH_CACHE_DB'), 'false')).toBe(false)
    expect(valueForUpdate(definition('CORS_ORIGINS_ALLOWED'), ['a'])).toEqual(['a'])
    for (const [key, value] of [['IMPORT_MAX_BYTES', 1.5], ['IMPORT_MAX_BYTES', 'many'], ['AUTH_CACHE_DB', 1], ['AUTH_EXPIRING_DURATION', 'soon'], ['CORS_ORIGINS_ALLOWED', [1]], ['SERVER_INTERFACE', 5]] as const) {
      expect(() => valueForUpdate(definition(key), value), `${key}=${value}`).toThrow(MongocampError)
    }
  })
})

describe('the collection mc_configuration', () => {
  it('registers every persistent key once with its type and keeps the secret', async () => {
    const documents = await first.persistence.collection.find({}).toArray()
    expect(documents).toHaveLength(first.config.allDefinitions().filter(definition => definition.persistent).length)
    const duration = documents.find(document => document.key === 'AUTH_EXPIRING_DURATION')!
    expect([duration.value, duration.configType, duration.needsRestartForActivation]).toEqual(['6 hours', 'Duration', false])
    const second = await instance()
    expect(second.config.string(ConfigKeys.AuthSecret)).toBe(first.config.string(ConfigKeys.AuthSecret))
  })

  it('lists all configurations sorted, hides the secrets and answers an unknown key with null', async () => {
    const list = await first.persistence.list()
    // every definition (60 in 2.10, more keys since 2.11)
    expect(list).toHaveLength(configDefinitions.length)
    expect(list.length).toBeGreaterThanOrEqual(62)
    expect(list.map(entry => entry.key)).toEqual([...list.map(entry => entry.key)].sort())
    expect(list.find(entry => entry.key === 'AUTH_SECRET')?.value).toBe(SecretMask)
    expect(await first.persistence.get('SERVER_INTERFACE')).toEqual({ key: 'SERVER_INTERFACE', value: '0.0.0.0', configType: 'String', comment: '', needsRestartForActivation: true, source: 'stored', defaultValue: '0.0.0.0', isDefault: true })
    expect(await first.persistence.get('CONNECTION_DATABASE')).toMatchObject({ value: databaseName, needsRestartForActivation: true })
    expect(await first.persistence.get('UNKNOWN')).toBeNull()
  })

  it('updates a value: active at once without restart, for the other instances with their refresh', async () => {
    const other = await instance()
    expect(await first.persistence.update('IMPORT_MAX_BYTES', 2000)).toBe(true)
    expect(first.config.number(ConfigKeys.ImportMaxBytes)).toBe(2000)
    expect(other.config.number(ConfigKeys.ImportMaxBytes)).toBe(1_073_741_824)
    await other.persistence.refresh(false)
    expect(other.config.number(ConfigKeys.ImportMaxBytes)).toBe(2000)
    // a key that needs a restart is stored, but not active
    expect(await first.persistence.update('SERVER_INTERFACE', 'localhost')).toBe(true)
    expect((await first.persistence.get('SERVER_INTERFACE'))?.value).toBe('localhost')
    expect(first.config.string(ConfigKeys.ServerInterface)).toBe('0.0.0.0')
    expect(await first.persistence.update('IMPORT_MAX_BYTES', 1_073_741_824)).toBe(true)
    expect(await first.persistence.update('SERVER_INTERFACE', '0.0.0.0')).toBe(true)
  })

  it('refuses unknown, non persistent and env keys with false; the env wins without being stored', async () => {
    expect(await first.persistence.update('UNKNOWN', 1)).toBe(false)
    expect(await first.persistence.update('CONNECTION_DATABASE', 'x')).toBe(false)
    const withEnv = await instance({ IMPORT_MAX_BYTES: '5' })
    expect(withEnv.config.number(ConfigKeys.ImportMaxBytes)).toBe(5)
    expect(await withEnv.persistence.get('IMPORT_MAX_BYTES')).toMatchObject({ value: 5, comment: 'updated by env' })
    expect(await withEnv.persistence.update('IMPORT_MAX_BYTES', 7)).toBe(false)
    expect((await first.persistence.collection.findOne({ key: 'IMPORT_MAX_BYTES' }))?.value).toBe(1_073_741_824)
  })

  it('resets a value to its default, marked as never changed (2.6.0)', async () => {
    expect(await first.persistence.update('IMPORT_MAX_BYTES', 2000)).toBe(true)
    expect((await first.persistence.collection.findOne({ key: 'IMPORT_MAX_BYTES' }))?.changedAt).toBeInstanceOf(Date)
    expect(await first.persistence.reset('IMPORT_MAX_BYTES')).toBe(true)
    expect(first.config.number(ConfigKeys.ImportMaxBytes)).toBe(1_073_741_824)
    const stored = await first.persistence.collection.findOne({ key: 'IMPORT_MAX_BYTES' })
    expect(stored?.value).toBe(1_073_741_824)
    expect(stored).not.toHaveProperty('changedAt')
    expect(await first.persistence.reset('UNKNOWN')).toBe(false)
    expect(await first.persistence.reset('CONNECTION_DATABASE')).toBe(false)
    expect(await first.persistence.reset('AUTH_SECRET')).toBe(false)
    expect(await (await instance({ IMPORT_MAX_BYTES: '5' })).persistence.reset('IMPORT_MAX_BYTES')).toBe(false)
  })

  it('upgrades a stored 401 of AUTH_GRANT_DENIED_STATUS that nobody set, keeps one an administrator set (2.6.0)', async () => {
    const collection = first.persistence.collection
    await collection.updateOne({ key: 'AUTH_GRANT_DENIED_STATUS' }, { $set: { value: new Long(401) }, $unset: { changedAt: '' } })
    const upgraded = await instance()
    expect(upgraded.config.number(ConfigKeys.AuthGrantDeniedStatus)).toBe(403)
    // 3.0.0: the stored document stays as it is, the value follows the current default
    expect((await collection.findOne({ key: 'AUTH_GRANT_DENIED_STATUS' }))?.value).toBe(401)
    expect(await upgraded.persistence.get('AUTH_GRANT_DENIED_STATUS')).toMatchObject({ value: 403, source: 'default', isDefault: true })
    expect(await first.persistence.update('AUTH_GRANT_DENIED_STATUS', 401)).toBe(true)
    expect((await instance()).config.number(ConfigKeys.AuthGrantDeniedStatus)).toBe(401)
    expect(await first.persistence.reset('AUTH_GRANT_DENIED_STATUS')).toBe(true)
  })

  it('upgrades an old default of CORS_HEADERS_EXPOSED that nobody set, keeps an own list (2.7.1)', async () => {
    const collection = first.persistence.collection
    const current = first.config.definition('CORS_HEADERS_EXPOSED')!.defaultValue as string[]
    expect(current).toContain('x-pagination-next')
    for (const legacy of LegacyCorsHeadersExposed) {
      await collection.updateOne({ key: 'CORS_HEADERS_EXPOSED' }, { $set: { value: legacy }, $unset: { changedAt: '' } })
      expect((await instance()).config.list(ConfigKeys.CorsHeadersExposed), legacy.join(',')).toEqual(current)
      expect((await collection.findOne({ key: 'CORS_HEADERS_EXPOSED' }))?.value).toEqual(legacy)
    }
    // a list an administrator set stays, even when it equals an old default
    const legacy = LegacyCorsHeadersExposed[0]!
    expect(await first.persistence.update('CORS_HEADERS_EXPOSED', legacy)).toBe(true)
    expect((await instance()).config.list(ConfigKeys.CorsHeadersExposed)).toEqual(legacy)
    // an own list from before 2.6.0 (no changedAt) that is no old default stays too
    const own = ['Content-Type', 'x-pagination-next', 'x-own']
    await collection.updateOne({ key: 'CORS_HEADERS_EXPOSED' }, { $set: { value: own }, $unset: { changedAt: '' } })
    expect((await instance()).config.list(ConfigKeys.CorsHeadersExposed)).toEqual(own)
    // the same headers in another order are no stored default
    const reordered = [...LegacyCorsHeadersExposed[0]!].reverse()
    await collection.updateOne({ key: 'CORS_HEADERS_EXPOSED' }, { $set: { value: reordered }, $unset: { changedAt: '' } })
    expect((await instance()).config.list(ConfigKeys.CorsHeadersExposed)).toEqual(reordered)
    expect(await first.persistence.reset('CORS_HEADERS_EXPOSED')).toBe(true)
  })

  it('upgrades the Scala defaults of AGGREGATION_STAGES_DENIED and DOCS_SWAGGER that nobody set, keeps patched ones (2.7.2)', async () => {
    const collection = first.persistence.collection
    const scalaStages = LegacyAggregationStagesDenied[0]!
    await collection.updateOne({ key: 'AGGREGATION_STAGES_DENIED' }, { $set: { value: scalaStages }, $unset: { changedAt: '' } })
    await collection.updateOne({ key: 'DOCS_SWAGGER' }, { $set: { value: true }, $unset: { changedAt: '' } })
    const upgraded = await instance()
    expect(upgraded.config.list(ConfigKeys.AggregationStagesDenied)).toEqual(expect.arrayContaining(['$collStats', '$indexStats', ...scalaStages]))
    expect(upgraded.config.boolean(ConfigKeys.DocsSwagger)).toBe(false)
    expect((await collection.findOne({ key: 'DOCS_SWAGGER' }))?.value).toBe(true)
    expect(await upgraded.persistence.get('DOCS_SWAGGER')).toMatchObject({ value: false, source: 'default', isDefault: true })
    // patched values stay
    expect(await first.persistence.update('AGGREGATION_STAGES_DENIED', scalaStages)).toBe(true)
    expect(await first.persistence.update('DOCS_SWAGGER', true)).toBe(true)
    const patched = await instance()
    expect(patched.config.list(ConfigKeys.AggregationStagesDenied)).toEqual(scalaStages)
    expect(patched.config.boolean(ConfigKeys.DocsSwagger)).toBe(true)
    // the env wins and nothing is stored
    const withEnv = await instance({ DOCS_SWAGGER: 'true' })
    expect(withEnv.config.boolean(ConfigKeys.DocsSwagger)).toBe(true)
    expect(await first.persistence.reset('AGGREGATION_STAGES_DENIED')).toBe(true)
    expect(await first.persistence.reset('DOCS_SWAGGER')).toBe(true)
  })

  it('tells where each value comes from and whether it is the current default (2.8.0)', async () => {
    const collection = first.persistence.collection
    // stored by the first start, equal to the default
    expect(await first.persistence.get('IMPORT_MAX_BYTES')).toMatchObject({ value: 1_073_741_824, source: 'stored', defaultValue: 1_073_741_824, isDefault: true })
    // a value an administrator set; equal to the default after a reset again
    expect(await first.persistence.update('IMPORT_MAX_BYTES', 2000)).toBe(true)
    expect(await first.persistence.get('IMPORT_MAX_BYTES')).toMatchObject({ value: 2000, source: 'patched', defaultValue: 1_073_741_824, isDefault: false })
    expect(await first.persistence.reset('IMPORT_MAX_BYTES')).toBe(true)
    expect(await first.persistence.get('IMPORT_MAX_BYTES')).toMatchObject({ source: 'stored', isDefault: true })
    // stored without update and not the default (an old default or a value set before 2.6.0); numbers compare across BSON types
    await collection.updateOne({ key: 'IMPORT_MAX_BYTES' }, { $set: { value: new Int32(5) } })
    expect(await first.persistence.get('IMPORT_MAX_BYTES')).toMatchObject({ value: 5, source: 'stored', isDefault: false })
    await collection.updateOne({ key: 'IMPORT_MAX_BYTES' }, { $set: { value: new Long(1_073_741_824) } })
    expect(await first.persistence.get('IMPORT_MAX_BYTES')).toMatchObject({ source: 'stored', isDefault: true })
    // lists only in the same order; durations in the stored text form
    const own = [...(first.config.definition('CORS_HEADERS_EXPOSED')!.defaultValue as string[])].reverse()
    await collection.updateOne({ key: 'CORS_HEADERS_EXPOSED' }, { $set: { value: own } })
    expect(await first.persistence.get('CORS_HEADERS_EXPOSED')).toMatchObject({ source: 'stored', isDefault: false })
    expect(await first.persistence.reset('CORS_HEADERS_EXPOSED')).toBe(true)
    expect(await first.persistence.get('AUTH_EXPIRING_DURATION')).toMatchObject({ value: '6 hours', defaultValue: '6 hours', isDefault: true })
    // the env, a not persistent key, a missing document
    expect(await (await instance({ IMPORT_MAX_BYTES: '5' })).persistence.get('IMPORT_MAX_BYTES')).toMatchObject({ value: 5, source: 'env', isDefault: false })
    expect(await first.persistence.get('CONNECTION_DATABASE')).toMatchObject({ source: 'env', isDefault: false })
    expect(await first.persistence.get('CONNECTION_AUTHDB')).toMatchObject({ value: 'admin', source: 'default', defaultValue: 'admin', isDefault: true })
    await collection.deleteOne({ key: 'BODY_MAX_BYTES' })
    expect(await first.persistence.get('BODY_MAX_BYTES')).toMatchObject({ source: 'default', isDefault: true })
    await first.persistence.reset('BODY_MAX_BYTES')
    // a generated default: no defaultValue, the secret never shown
    const secret = await first.persistence.get('AUTH_SECRET')
    expect(secret).toMatchObject({ value: SecretMask, source: 'stored', isDefault: true })
    expect(secret).not.toHaveProperty('defaultValue')
    for (const entry of await first.persistence.list()) {
      expect(['env', 'option', 'patched', 'stored', 'default'], entry.key).toContain(entry.source)
    }
  })

  it('answers a value of an option of the server as source option (2.8.0)', async () => {
    const config = new ConfigStore({ env: { CONNECTION_DATABASE: databaseName }, values: { IMPORT_MAX_BYTES: 7 } })
    const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
    await database.connect()
    connections.push(database)
    const persistence = new ConfigPersistence(database, config)
    await persistence.initialize(false)
    expect(await persistence.get('IMPORT_MAX_BYTES')).toMatchObject({ value: 7, source: 'option', isDefault: false })
  })

  it('warns once at the start about stored values that nobody set and that are no default, keys only (2.8.0)', async () => {
    const start = async (env: Record<string, string> = {}) => {
      const warnings: string[] = []
      const config = new ConfigStore({ env: { CONNECTION_DATABASE: databaseName, ...env } })
      const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
      await database.connect()
      connections.push(database)
      const persistence = new ConfigPersistence(database, config, undefined, { info: () => {}, warn: message => warnings.push(message), error: () => {} })
      await persistence.initialize(false)
      return { warnings, persistence }
    }
    const collection = first.persistence.collection
    expect((await start()).warnings).toEqual([])
    // an unmarked value that is no default
    await collection.updateOne({ key: 'IMPORT_MAX_BYTES' }, { $set: { value: 123_456 } })
    await collection.updateOne({ key: 'BODY_MAX_BYTES' }, { $set: { value: 654_321 } })
    const unmarked = await start()
    expect(unmarked.warnings).toHaveLength(1)
    expect(unmarked.warnings[0]).toContain('BODY_MAX_BYTES, IMPORT_MAX_BYTES')
    expect(unmarked.warnings[0]).not.toContain('123456')
    expect(await unmarked.persistence.unmarkedNonDefaults()).toEqual(['BODY_MAX_BYTES', 'IMPORT_MAX_BYTES'])
    // a patched value and an env override are deliberate
    expect(await first.persistence.update('IMPORT_MAX_BYTES', 123_456)).toBe(true)
    const patched = await start({ BODY_MAX_BYTES: '1000' })
    expect(patched.warnings).toEqual([])
    // an old default listed in LegacyDefaults is upgraded before, so it is not reported
    await collection.updateOne({ key: 'DOCS_SWAGGER' }, { $set: { value: true }, $unset: { changedAt: '' } })
    expect((await start({ BODY_MAX_BYTES: '1000' })).warnings).toEqual([])
    expect(await first.persistence.reset('IMPORT_MAX_BYTES')).toBe(true)
    expect(await first.persistence.reset('BODY_MAX_BYTES')).toBe(true)
  })

  it('names every legacy default against a known key with a value of its type', () => {
    for (const { key, values } of LegacyDefaults) {
      const definition = first.config.definition(key)
      expect(definition?.persistent, key).toBe(true)
      for (const value of values) {
        expect(fromStored(definition!.type, value), `${key}=${JSON.stringify(value)}`).not.toBeUndefined()
        expect(value, `${key}: an old default is not the current one`).not.toEqual(definition!.defaultValue)
      }
    }
  })
})
