import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { Document } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import type { MongocampFeature } from '../features'
import { checkName, CollectionSeparator, databaseOf, parseCollectionName } from './names'

/**
 * Declared collections (2.3.0): a collection with a schema of any Standard Schema library (Zod 4, Valibot, ArkType, ...). One declaration
 * gives the TypeScript type of its documents, the validation of the documents written through the API and the validator of MongoDB
 * (`validation`). A host registers its declarations with `server.use(collections([...]))`; the Nuxt module does that for the files in
 * `server/mongocamp/`.
 *
 *   export default defineMongocampCollection({
 *     name: 'orders',
 *     schema: z.object({ customer: z.string(), qty: z.int().min(1) }),
 *   })
 */

/**
 * What a declaration does with documents that do not match its schema: `off` nothing, `warn` logs them but writes them (and the validator
 * of MongoDB only warns), `error` refuses them (400, and MongoDB refuses them from every other client too).
 */
export type ValidationMode = 'off' | 'warn' | 'error'

export const DefaultValidationMode: ValidationMode = 'warn'

export interface MongocampCollectionDefinition<S extends StandardSchemaV1 = StandardSchemaV1> {
  /** The name of the collection, without database. */
  name: string
  /** The database of the collection, the default database of the server when omitted. */
  database?: string
  /** The schema of the documents as they are stored, with the values of the driver (`ObjectId`, `Date`, ...). */
  schema: S
  /** Default `warn`. */
  validation?: ValidationMode
  /** A `$jsonSchema` validator for MongoDB that replaces the one converted from the schema (for schemas without JSON Schema form). */
  validator?: Document
  /** Where the declaration comes from (a file), for the messages; set by the Nuxt module. */
  source?: string
}

/** The type of the documents of a declaration: `InferDocument<typeof orders>`. */
export type InferDocument<D extends MongocampCollectionDefinition> = StandardSchemaV1.InferOutput<D['schema']>

/** The input type of the documents of a declaration (before defaults and transforms of the schema). */
export type InferDocumentInput<D extends MongocampCollectionDefinition> = StandardSchemaV1.InferInput<D['schema']>

const validationModes: readonly ValidationMode[] = ['off', 'warn', 'error']

function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  const props = (value as { '~standard'?: { version?: unknown, validate?: unknown } } | null)?.['~standard']
  return props !== undefined && props.version === 1 && typeof props.validate === 'function'
}

/** Declares a collection; checks the declaration and keeps the type of its schema for `InferDocument`. */
export function defineMongocampCollection<S extends StandardSchemaV1>(definition: MongocampCollectionDefinition<S>): MongocampCollectionDefinition<S> {
  const where = definition.source !== undefined ? ` (${definition.source})` : ''
  if (typeof definition.name !== 'string' || definition.name.trim() === '' || definition.name.includes(CollectionSeparator)) {
    throw new Error(`the declared collection needs a name without "${CollectionSeparator}"${where}: ${String(definition.name)}`)
  }
  if (!isStandardSchema(definition.schema)) {
    throw new Error(`the schema of the declared collection ${definition.name} is no Standard Schema (Zod 4, Valibot, ArkType, ...)${where}`)
  }
  if (definition.validation !== undefined && !validationModes.includes(definition.validation)) {
    throw new Error(`the validation of the declared collection ${definition.name} must be one of ${validationModes.join(', ')}${where}: ${String(definition.validation)}`)
  }
  return definition
}

/** A registered declaration with its database resolved. */
export interface DeclaredCollection {
  definition: MongocampCollectionDefinition
  databaseName: string
  validation: ValidationMode
}

/** The declarations of a server by database and collection; `context.collections`. */
export class CollectionRegistry {
  private readonly entries = new Map<string, DeclaredCollection>()

  private static key(databaseName: string, name: string): string {
    return `${databaseName}${CollectionSeparator}${name}`
  }

  /** The declaration of a collection, by its database and name. */
  find(databaseName: string, name: string): DeclaredCollection | undefined {
    return this.entries.get(CollectionRegistry.key(databaseName, name))
  }

  /** The declaration of a collection as the routes name it (`orders`, `otherdb:orders`). */
  resolve(context: Pick<MongocampContext, 'database'>, collection: string): DeclaredCollection | undefined {
    if (this.entries.size === 0) {
      return undefined
    }
    const name = parseCollectionName(collection)
    return this.find(databaseOf(context.database, name).databaseName, name.name)
  }

  get size(): number {
    return this.entries.size
  }

  all(): DeclaredCollection[] {
    return [...this.entries.values()]
  }

  /** Adds declarations, all or none (a collection that is declared twice is an error); the returned function removes them. */
  add(declared: DeclaredCollection[]): () => void {
    const keys = new Set<string>()
    for (const entry of declared) {
      const key = CollectionRegistry.key(entry.databaseName, entry.definition.name)
      const existing = this.entries.get(key) ?? (keys.has(key) ? declared.find(other => CollectionRegistry.key(other.databaseName, other.definition.name) === key) : undefined)
      if (existing !== undefined) {
        const sources = [existing.definition.source, entry.definition.source].map(source => source ?? 'unknown source').join(' and ')
        throw new Error(`the collection ${key} is declared twice (${sources})`)
      }
      keys.add(key)
    }
    for (const entry of declared) {
      this.entries.set(CollectionRegistry.key(entry.databaseName, entry.definition.name), entry)
    }
    return () => {
      for (const key of keys) {
        this.entries.delete(key)
      }
    }
  }
}

/** Resolves the database of declarations and checks their names against the rules of the server (reserved names, length, ...). */
export function declare(context: Pick<MongocampContext, 'database' | 'config'>, definitions: MongocampCollectionDefinition[]): DeclaredCollection[] {
  const systemPrefix = context.config.string(ConfigKeys.AuthPrefix)
  return definitions.map((definition) => {
    defineMongocampCollection(definition)
    try {
      checkName(definition.name, systemPrefix, `the name of the declared collection ${definition.name}`)
    }
    catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}${definition.source !== undefined ? ` (${definition.source})` : ''}`, { cause: error })
    }
    return {
      definition,
      databaseName: databaseOf(context.database, { database: definition.database, name: definition.name }).databaseName,
      validation: definition.validation ?? DefaultValidationMode,
    }
  })
}

/**
 * Registers declared collections in the server (`server.use(collections([orders, customers]))`). Several calls with different
 * declarations add up; a collection declared twice stops the feature. Stopped by `server.close()`, which removes the declarations.
 */
export function collections(definitions: MongocampCollectionDefinition[]): MongocampFeature {
  const names = definitions.map(definition => (definition.database !== undefined ? `${definition.database}${CollectionSeparator}` : '') + definition.name).sort()
  return {
    name: `collections(${names.join(',')})`,
    setup: (context) => {
      const remove = context.collections.add(declare(context, definitions))
      return () => {
        remove()
      }
    },
  }
}
