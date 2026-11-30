import type { ConfigDefinition, ConfigKey, ConfigType } from './definitions'
import { configDefinitions } from './definitions'
import { parseDuration } from './duration'

export class ConfigurationError extends Error {
  constructor(public readonly key: string, message: string) {
    super(`configuration ${key}: ${message}`)
    this.name = 'ConfigurationError'
  }
}

export type ConfigEnv = Record<string, string | undefined>

export interface ConfigSources {
  /** Environment variables, `process.env` when omitted. */
  env?: ConfigEnv | undefined
  /** Programmatic values (e.g. from Nuxt runtimeConfig). Strings are parsed like env values, other values are taken as they are. */
  values?: Partial<Record<ConfigKey, unknown>> | undefined
}

/** Converts a string (env variable) into the internal value of a configuration type, like `ConfigurationRead.convertStringToValue`. */
export function convertStringToValue(key: string, raw: string, type: ConfigType): unknown {
  switch (type) {
    case 'String':
      return raw
    case 'Option[String]':
      return raw === '' ? undefined : raw
    case 'Long': {
      const value = Number(raw.trim())
      if (!Number.isInteger(value)) {
        throw new ConfigurationError(key, `"${raw}" is not a whole number`)
      }
      return value
    }
    case 'Boolean': {
      const normalized = raw.trim().toLowerCase()
      if (normalized !== 'true' && normalized !== 'false') {
        throw new ConfigurationError(key, `"${raw}" is not a boolean`)
      }
      return normalized === 'true'
    }
    case 'Duration': {
      const value = parseDuration(raw)
      if (value === undefined) {
        throw new ConfigurationError(key, `"${raw}" is not a duration`)
      }
      return value
    }
    case 'List[String]':
      return parseStringList(raw)
  }
}

/**
 * Lists are JSON arrays in the env (`["a","b"]`), as in the Scala server. A value that is no JSON array is read as a comma separated
 * list (the Scala server ignored it and used an empty list).
 */
function parseStringList(raw: string): string[] {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return []
  }
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return parsed.map(entry => typeof entry === 'string' ? entry : JSON.stringify(entry))
      }
    }
    catch {
      // fall through to the comma separated form
    }
  }
  return trimmed.split(',').map(entry => entry.trim()).filter(entry => entry !== '')
}

function resolveDefault(definition: ConfigDefinition): unknown {
  return typeof definition.defaultValue === 'function' ? (definition.defaultValue as () => unknown)() : definition.defaultValue
}

/**
 * In-memory view of all configurations. Precedence: definition default < programmatic values < env.
 * Persistent configurations are read from the configuration collection after the connect (`ConfigPersistence`), the env and
 * programmatic values still win.
 */
export class ConfigStore {
  private readonly definitions = new Map<string, ConfigDefinition>()
  private readonly values = new Map<string, unknown>()
  /** Keys with a value of the env or of the programmatic values: they win over the configuration collection. */
  private readonly overrides = new Map<string, 'env' | 'programmatic'>()

  constructor(sources: ConfigSources = {}, definitions: ConfigDefinition[] = configDefinitions) {
    const env = sources.env ?? process.env
    for (const definition of definitions) {
      this.definitions.set(definition.key, definition)
      let value = resolveDefault(definition)
      const programmatic = sources.values?.[definition.key as ConfigKey]
      if (programmatic !== undefined) {
        value = typeof programmatic === 'string' ? convertStringToValue(definition.key, programmatic, definition.type) : programmatic
        this.overrides.set(definition.key, 'programmatic')
      }
      const envValue = env[definition.key]
      if (envValue !== undefined) {
        value = convertStringToValue(definition.key, envValue, definition.type)
        this.overrides.set(definition.key, 'env')
      }
      this.values.set(definition.key, value)
    }
  }

  get<T = unknown>(key: ConfigKey): T {
    if (!this.definitions.has(key)) {
      throw new ConfigurationError(key, 'is not registered')
    }
    return this.values.get(key) as T
  }

  string(key: ConfigKey): string {
    return this.get<string>(key)
  }

  number(key: ConfigKey): number {
    return this.get<number>(key)
  }

  boolean(key: ConfigKey): boolean {
    return this.get<boolean>(key)
  }

  list(key: ConfigKey): string[] {
    return this.get<string[]>(key)
  }

  optional(key: ConfigKey): string | undefined {
    return this.get<string | undefined>(key)
  }

  set(key: ConfigKey, value: unknown): void {
    if (!this.definitions.has(key)) {
      throw new ConfigurationError(key, 'is not registered')
    }
    this.values.set(key, value)
  }

  /** Where an overriding value comes from, `undefined` for a value of the default or of the configuration collection. */
  overrideOf(key: string): 'env' | 'programmatic' | undefined {
    return this.overrides.get(key)
  }

  /** A value of the configuration collection; a key with a value of the env or of the programmatic values keeps that value. */
  applyPersisted(key: string, value: unknown): boolean {
    if (!this.definitions.has(key) || this.overrides.has(key)) {
      return false
    }
    this.values.set(key, value)
    return true
  }

  definition(key: string): ConfigDefinition | undefined {
    return this.definitions.get(key)
  }

  allDefinitions(): ConfigDefinition[] {
    return [...this.definitions.values()]
  }
}
