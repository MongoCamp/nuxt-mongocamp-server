import type { Collection, Document } from 'mongodb'
import { Double, Int32, Long } from 'mongodb'
import type { MongocampDatabase } from '../database'
import type { EventBus } from '../events/bus'
import type { MongocampLogger } from '../logger'
import { MongocampError } from '../http/errors'
import type { ConfigDefinition, ConfigKey, ConfigType } from './definitions'
import { ConfigKeys } from './definitions'
import { formatDuration, parseDuration } from './duration'
import type { ConfigStore } from './store'
import { convertStringToValue } from './store'

/**
 * The persistent configurations in the collection `<AUTH_PREFIX>configuration` (`ConfigurationRead.scala`, `ConfigurationService.scala`):
 * one document `{ key, value, configType, comment, needsRestartForActivation }` per key. A missing key is inserted with its default at
 * startup (`registerConfig`); values written by the Scala server are read as they are (durations as text, numbers as Int32 / Int64).
 *
 * Differences to the Scala server: an env (or programmatic) value wins without being written into the collection (the Scala server
 * replaced the document with comment "updated by env"), and an update is checked against the type of the configuration.
 */

/**
 * 2.8.0: where the active value of a configuration comes from — the env, an option of `createMongocampServer`, an administrator's
 * update (`changedAt`), a value stored without update (written as the default by a first start, possibly by an older server), or the
 * default (nothing stored, or not persistent).
 */
export type ConfigurationSource = 'env' | 'option' | 'patched' | 'stored' | 'default'

export interface MongoCampConfiguration {
  key: string
  value: unknown
  configType: string
  comment: string
  needsRestartForActivation: boolean
  /** 2.8.0 */
  source: ConfigurationSource
  /** 2.8.0: the current default in the form of `value`; left out for a generated default (`AUTH_SECRET`). */
  defaultValue?: unknown
  /** 2.8.0: `value` is the current default (always true for a generated default that nobody changed). */
  isDefault: boolean
}

/** A document of the collection (`changedAt` since 2.6.0, set by an update). */
export type StoredConfiguration = Omit<MongoCampConfiguration, 'source' | 'defaultValue' | 'isDefault'> & { changedAt?: Date }

/** Comment of a configuration that is set by the env, like the Scala server wrote it. */
export const EnvComment = 'updated by env'

/** Values that the API does not give away (the password of the database, the secret of the tokens). */
export const SecretKeys = new Set<string>(['CONNECTION_PASSWORD', 'AUTH_SECRET'])
export const SecretMask = '********'

/**
 * The earlier defaults of `CORS_HEADERS_EXPOSED`, stored at the first start of a database: the Scala server's, the Nitro server's before
 * cursor paging (2.0.0) and the one before `x-export-max-documents` (2.6.0). A stored one that nobody set becomes the current default.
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

/**
 * Stored values that earlier servers wrote as their default at the first start of a database, per key. At the start, a stored value
 * that equals one of them and that no update set (no `changedAt`) becomes the current default; a list matches only exactly, in this
 * order. An administrator who wants the old value patches it again (then it is marked and stays).
 */
export const LegacyDefaults: ReadonlyArray<{ key: ConfigKey, since: string, values: unknown[] }> = [
  // a database created before 2.2.0 kept answering 401 for a missing grant
  { key: ConfigKeys.AuthGrantDeniedStatus, since: '2.6.0', values: [401] },
  // without x-pagination-next a browser cannot read the cursor, and a cursor read ends after the first page without saying so
  { key: ConfigKeys.CorsHeadersExposed, since: '2.7.1', values: LegacyCorsHeadersExposed },
  // the Scala server allowed $collStats and $indexStats
  { key: ConfigKeys.AggregationStagesDenied, since: '2.7.2', values: LegacyAggregationStagesDenied },
  // the Scala server served the API reference by default
  { key: ConfigKeys.DocsSwagger, since: '2.7.2', values: [true] },
]

/** Interval in which an instance reads the changes of other instances. */
export const RefreshIntervalMillis = 60_000

function plainNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return value
  }
  if (value instanceof Long || value instanceof Int32 || value instanceof Double) {
    return Number(value.valueOf())
  }
  return undefined
}

/** A stored value as the internal value of the type (durations in milliseconds), `undefined` if it does not fit the type. */
export function fromStored(type: ConfigType, value: unknown): unknown {
  if (value === null || value === undefined) {
    return type === 'Option[String]' ? undefined : type === 'List[String]' ? [] : undefined
  }
  switch (type) {
    case 'String':
    case 'Option[String]':
      return typeof value === 'string' ? value : undefined
    case 'Long': {
      const number = plainNumber(value)
      return number !== undefined && Number.isInteger(number) ? number : typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : undefined
    }
    case 'Boolean':
      return typeof value === 'boolean' ? value : undefined
    case 'Duration':
      return typeof value === 'string' ? parseDuration(value) : plainNumber(value)
    case 'List[String]':
      return Array.isArray(value) && value.every(entry => typeof entry === 'string') ? value : undefined
  }
}

/** The internal value as stored and answered: durations as text like Scala's `Duration.toString` (`6 hours`). */
export function toStored(type: ConfigType, value: unknown): unknown {
  if (value === undefined) {
    return null
  }
  return type === 'Duration' && typeof value === 'number' ? formatDuration(value) : value
}

function invalidValue(key: string, type: ConfigType, detail = ''): MongocampError {
  return MongocampError.badRequest(`invalid value for configuration ${key} of type ${type}${detail ? `: ${detail}` : ''}`)
}

/** The value of an update (`JsonValue[Any]`) as internal value of the type; text is read like an env value. */
export function valueForUpdate(definition: ConfigDefinition, value: unknown): unknown {
  const { key, type } = definition
  if (typeof value === 'string' && type !== 'String' && type !== 'Option[String]') {
    try {
      return convertStringToValue(key, value, type)
    }
    catch (error) {
      throw invalidValue(key, type, error instanceof Error ? error.message : String(error))
    }
  }
  if (type === 'Duration') {
    const millis = plainNumber(value)
    if (millis === undefined || millis < 0) {
      throw invalidValue(key, type, 'a duration like "6h" or "60 seconds" is expected')
    }
    return millis
  }
  const converted = fromStored(type, value)
  if (converted === undefined && !(type === 'Option[String]' && value === null)) {
    throw invalidValue(key, type)
  }
  return converted
}

export class ConfigPersistence {
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(private readonly database: MongocampDatabase, private readonly config: ConfigStore, private readonly events?: EventBus, private readonly logger?: MongocampLogger) {}

  get collection(): Collection {
    return this.database.db().collection(this.database.internalCollectionName('configuration'))
  }

  private persistentDefinitions(): ConfigDefinition[] {
    return this.config.allDefinitions().filter(definition => definition.persistent)
  }

  /** Registers the missing keys with their defaults (`registerConfig`) and reads the stored values; the refresh starts if wanted. */
  async initialize(refreshMillis: number | false = RefreshIntervalMillis): Promise<void> {
    await this.collection.createIndex({ key: 1 }, { unique: true })
    for (const definition of this.persistentDefinitions()) {
      const document: StoredConfiguration = {
        key: definition.key,
        // an override is no default: the default of the definition is stored (the secret is generated once and then kept)
        value: toStored(definition.type, this.config.overrideOf(definition.key) ? defaultOf(definition) : this.config.get(definition.key as ConfigKey)),
        configType: definition.type,
        comment: '',
        needsRestartForActivation: definition.needsRestartForActivation,
      }
      await this.collection.updateOne({ key: definition.key }, { $setOnInsert: document }, { upsert: true })
    }
    await this.upgradeLegacyDefaults()
    await this.warnUnmarkedNonDefaults()
    await this.refresh(true)
    if (refreshMillis !== false) {
      this.timer = setInterval(() => {
        this.refresh(false).catch(() => undefined)
      }, refreshMillis)
      this.timer.unref?.()
    }
  }

  /** Replaces the stored old defaults of `LegacyDefaults` that nobody set (no `changedAt`, written since 2.6.0) by the current ones. */
  private async upgradeLegacyDefaults(): Promise<void> {
    for (const { key, values } of LegacyDefaults) {
      const definition = this.config.definition(key)
      if (!definition) {
        continue
      }
      // an array query value matches only the exact list in this order; a number matches Int32, Int64 and Double alike
      await this.collection.updateOne(
        { key, value: { $in: values }, changedAt: { $exists: false } },
        { $set: { value: toStored(definition.type, defaultOf(definition)) } },
      )
    }
  }

  /**
   * 2.8.0: the keys whose stored value nobody set (no `changedAt`) and that differ from the current default — written as the default by
   * an older server at the first start, or set before 2.6.0. An env or option override hides the stored value, so it is not listed.
   */
  async unmarkedNonDefaults(): Promise<string[]> {
    return (await this.list()).filter(entry => entry.source === 'stored' && !entry.isDefault).map(entry => entry.key)
  }

  /** 2.8.0: one warning at the start, keys only (values can be secret). */
  private async warnUnmarkedNonDefaults(): Promise<void> {
    if (!this.logger) {
      return
    }
    const keys = await this.unmarkedNonDefaults()
    if (keys.length > 0) {
      this.logger.warn(`[mongocamp] stored configurations that nobody changed differ from the current default (an old default or a value set before 2.6.0): ${keys.join(', ')}. Check GET /system/configurations (isDefault: false), reset with DELETE /system/configurations/{key} or patch to keep.`)
    }
  }

  /** Reads the stored values; at startup also the keys that need a restart, later only the ones that are active at once. */
  async refresh(startup: boolean): Promise<void> {
    const documents = await this.collection.find({}).toArray()
    for (const document of documents) {
      const definition = this.config.definition(String(document.key))
      if (!definition?.persistent || (!startup && definition.needsRestartForActivation)) {
        continue
      }
      const value = fromStored(definition.type, document.value)
      if (value !== undefined) {
        this.config.applyPersisted(definition.key, value)
      }
    }
  }

  /** A configuration as answered by the API: the stored one, the one of the env, or a non persistent one. */
  private answer(definition: ConfigDefinition, stored: Document | undefined): MongoCampConfiguration {
    const override = this.config.overrideOf(definition.key)
    let value: unknown
    if (!definition.persistent || override || !stored) {
      value = toStored(definition.type, this.config.get(definition.key as ConfigKey))
    }
    else {
      const converted = fromStored(definition.type, stored.value)
      value = converted === undefined ? stored.value ?? null : toStored(definition.type, converted)
    }
    const source: ConfigurationSource = override === 'env'
      ? 'env'
      : override === 'programmatic'
        ? 'option'
        : !definition.persistent || !stored
            ? 'default'
            : stored.changedAt !== undefined ? 'patched' : 'stored'
    const generated = typeof definition.defaultValue === 'function'
    let defaultValue = generated ? undefined : toStored(definition.type, definition.defaultValue)
    const isDefault = generated ? source === 'stored' || source === 'default' : sameStoredValue(value, defaultValue)
    if (SecretKeys.has(definition.key)) {
      value = masked(value)
      defaultValue = masked(defaultValue)
    }
    return {
      key: definition.key,
      value,
      configType: definition.type,
      comment: override === 'env' ? EnvComment : String(stored?.comment ?? ''),
      needsRestartForActivation: definition.needsRestartForActivation,
      source,
      ...(generated ? {} : { defaultValue }),
      isDefault,
    }
  }

  /** All configurations sorted by key (`getAllRegisteredConfigurations`). */
  async list(): Promise<MongoCampConfiguration[]> {
    const stored = new Map((await this.collection.find({}).toArray()).map(document => [String(document.key), document]))
    return this.config.allDefinitions()
      .map(definition => this.answer(definition, stored.get(definition.key)))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  }

  async get(key: string): Promise<MongoCampConfiguration | null> {
    const definition = this.config.definition(key)
    if (!definition) {
      return null
    }
    const stored = definition.persistent ? await this.collection.findOne({ key }) : null
    return this.answer(definition, stored ?? undefined)
  }

  /**
   * `updateConfig`: false for an unknown, a non persistent and an env key. The value of a key that needs no restart is active at once
   * in this instance, the other instances read it with their next refresh.
   */
  async update(key: string, value: unknown): Promise<boolean> {
    const definition = this.config.definition(key)
    if (!definition?.persistent || this.config.overrideOf(key) === 'env') {
      return false
    }
    const internal = valueForUpdate(definition, value)
    const stored = toStored(definition.type, internal)
    // 2.6.0: changedAt marks a value an administrator set (a stored default has none)
    const before = await this.collection.findOneAndUpdate({ key }, { $set: { value: stored, changedAt: new Date() } })
    if (!before) {
      return false
    }
    this.events?.publish('config:update', { key, newValue: SecretKeys.has(key) ? SecretMask : stored, oldValue: SecretKeys.has(key) ? SecretMask : before.value, callingMethod: 'updateConfig' })
    if (!definition.needsRestartForActivation) {
      this.config.applyPersisted(key, internal)
    }
    return true
  }

  /**
   * 2.6.0: the default again (`DELETE /system/configurations/{key}`), at once in this instance for a key that needs no restart. The
   * reasons it is not possible are answered by the route (unknown, not persistent, set by the environment, a generated default).
   */
  async reset(key: string): Promise<boolean> {
    const definition = this.config.definition(key)
    if (!definition?.persistent || this.config.overrideOf(key) === 'env' || typeof definition.defaultValue === 'function') {
      return false
    }
    const internal = definition.defaultValue
    const stored = toStored(definition.type, internal)
    const before = await this.collection.findOneAndUpdate({ key }, { $set: { value: stored, comment: '' }, $unset: { changedAt: '' } }, { upsert: true })
    this.events?.publish('config:update', { key, newValue: SecretKeys.has(key) ? SecretMask : stored, oldValue: SecretKeys.has(key) ? SecretMask : before?.value ?? null, callingMethod: 'resetConfig' })
    if (!definition.needsRestartForActivation) {
      this.config.applyPersisted(key, internal)
    }
    return true
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }
}

function masked(value: unknown): unknown {
  return value !== null && value !== undefined && value !== '' ? SecretMask : value
}

/** Two values in the stored form (as answered): lists only in the same order, numbers by value. */
export function sameStoredValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((entry, index) => sameStoredValue(entry, b[index]))
  }
  const numberA = plainNumber(a)
  const numberB = plainNumber(b)
  if (numberA !== undefined || numberB !== undefined) {
    return numberA === numberB
  }
  return (a ?? null) === (b ?? null)
}

function defaultOf(definition: ConfigDefinition): unknown {
  return typeof definition.defaultValue === 'function' ? (definition.defaultValue as () => unknown)() : definition.defaultValue
}
