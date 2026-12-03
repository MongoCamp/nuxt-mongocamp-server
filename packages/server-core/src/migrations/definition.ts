import type { ClientSession, Db } from 'mongodb'
import type { MongocampContext } from '../context'
import type { MongocampLogger } from '../logger'
import type { ServerCollection } from '../documents/server-collection'

/**
 * Migrations (2.11.0): data changes that run once per database, in the order of their ids — rename a field, backfill a default, split a
 * collection. A Nuxt application keeps them in `server/mongocamp/migrations/<id>.ts` (the file name is the id), a standalone host passes
 * them with `server.use(migrations([...]))`.
 *
 *   export default defineMongocampMigration({
 *     description: 'split name into first and last',
 *     async up({ db }) {
 *       for await (const person of db.collection('people').find({ name: { $exists: true } })) { ... }
 *     },
 *   })
 */

export interface MigrationContext {
  /** The default database of the server; driver writes are not checked (no grants, no behaviours, no events). */
  db: Db
  /** The core of the server (configuration, database, collections, ...). */
  context: MongocampContext
  /** The documents of a collection with the rules of the API as the user `system` (behaviours, validation, audit, events). */
  collection: <T = Record<string, unknown>>(name: string) => ServerCollection<T>
  /** The session of the transaction (`transaction: true`); pass it to driver calls: `{ session }`. */
  session?: ClientSession | undefined
  log: MongocampLogger
}

export interface MigrationDefinition {
  /** Orders the migrations (text order: `2026-12-10-split-names`); the file name in `server/mongocamp/migrations/`. */
  id?: string
  description?: string
  /** Runs `up` (and `down`) in a transaction (needs a replica set): a throw rolls every write of the session back. */
  transaction?: boolean
  up: (context: MigrationContext) => Promise<void> | void
  /** Undoes `up`; run only by an explicit `mongocamp migrate down <id>`. */
  down?: (context: MigrationContext) => Promise<void> | void
  /** Where the migration comes from (a file), for the messages; set by the Nuxt module. */
  source?: string
}

/** A migration with its id. */
export interface ResolvedMigration extends MigrationDefinition {
  id: string
}

/** Declares a migration and checks it; the id may come from the file name (Nuxt module). */
export function defineMongocampMigration<const D extends MigrationDefinition>(definition: D): D {
  if (definition === null || typeof definition !== 'object') {
    throw new TypeError('a migration must be an object with up()')
  }
  const where = definition.source !== undefined ? ` (${definition.source})` : ''
  const name = definition.id !== undefined ? `the migration ${definition.id}` : 'a migration'
  if (typeof definition.up !== 'function') {
    throw new TypeError(`${name} needs a function up()${where}`)
  }
  if (definition.down !== undefined && typeof definition.down !== 'function') {
    throw new TypeError(`down of ${name} must be a function${where}`)
  }
  if (definition.id !== undefined && (typeof definition.id !== 'string' || definition.id.trim() === '')) {
    throw new TypeError(`the id of a migration must be a text${where}`)
  }
  return definition
}

/** The migrations with ids, sorted; a missing or repeated id is an error. */
export function resolveMigrations(definitions: readonly MigrationDefinition[]): ResolvedMigration[] {
  const seen = new Map<string, MigrationDefinition>()
  for (const definition of definitions) {
    defineMongocampMigration(definition)
    if (definition.id === undefined) {
      throw new Error(`a migration has no id${definition.source !== undefined ? ` (${definition.source})` : ''}`)
    }
    const existing = seen.get(definition.id)
    if (existing !== undefined) {
      throw new Error(`the migration ${definition.id} is defined twice (${existing.source ?? 'unknown source'} and ${definition.source ?? 'unknown source'})`)
    }
    seen.set(definition.id, definition)
  }
  return [...seen.values()].map(definition => definition as ResolvedMigration).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
