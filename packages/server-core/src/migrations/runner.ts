import { createHash } from 'node:crypto'
import type { ClientSession, Collection } from 'mongodb'
import type { MongocampContext } from '../context'
import { createServerCollection } from '../documents/server-collection'
import type { DocumentService } from '../documents/service'
import { inTransaction } from '../documents/transaction'
import { MongocampError } from '../http/errors'
import type { LockOptions } from '../system/lock'
import { tryLock } from '../system/lock'
import type { MigrationContext, MigrationDefinition, ResolvedMigration } from './definition'
import { resolveMigrations } from './definition'

/**
 * The runner of the migrations (2.11.0): applies the pending ones in the order of their ids, once across instances — the instance that
 * takes the lock `migrations` (a lease in `<AUTH_PREFIX>locks`) runs them, the others wait for it and find nothing left to do. Each run is
 * recorded in `<AUTH_PREFIX>migrations` (`_id` = id, checksum, times, error). A failed migration is recorded with its error and stops the
 * run (and the start); the next run tries it again.
 */

export const MigrationsCollection = 'migrations'
export const MigrationsLock = 'migrations'

export interface MigrationRecord {
  _id: string
  description?: string
  /** A hash of the source of `up` and `down`: a changed migration that was applied already is reported (`changed`), not run again. */
  checksum: string
  startedAt: Date
  finishedAt?: Date
  durationMs?: number
  /** The message of the error of the last run; absent after a successful one. */
  error?: string
}

export type MigrationState = 'applied' | 'pending' | 'failed' | 'changed'

export interface MigrationStatus {
  id: string
  description?: string
  state: MigrationState
  /** Known to the server (false: a record of a migration that is no longer defined). */
  defined: boolean
  /** Can be undone (`down`). */
  reversible: boolean
  record?: MigrationRecord
}

export interface RunnerOptions extends LockOptions {
  /** How long an instance waits for another one that runs the migrations, default 10 minutes. */
  waitMs?: number
  /** How often the lock is asked for while waiting, default 500 ms. */
  pollMs?: number
}

export function checksumOf(definition: MigrationDefinition): string {
  return createHash('sha256').update(`${definition.up.toString()}\n${definition.down?.toString() ?? ''}`).digest('hex').slice(0, 16)
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class MigrationRunner {
  readonly migrations: ResolvedMigration[]
  /** True once a run at the start (or by request) found nothing pending (readiness, 2.11.0). */
  done = false

  constructor(private readonly context: MongocampContext, definitions: readonly MigrationDefinition[], private readonly options: RunnerOptions = {}) {
    this.migrations = resolveMigrations(definitions)
  }

  get records(): Collection<MigrationRecord> {
    return this.context.database.db().collection<MigrationRecord>(this.context.database.internalCollectionName(MigrationsCollection))
  }

  private async recordsById(): Promise<Map<string, MigrationRecord>> {
    return new Map((await this.records.find({}).toArray()).map(record => [record._id, record]))
  }

  /** Every defined migration and every recorded one, by id. */
  async status(): Promise<MigrationStatus[]> {
    const records = await this.recordsById()
    const statuses: MigrationStatus[] = this.migrations.map((migration) => {
      const record = records.get(migration.id)
      const state: MigrationState = record === undefined
        ? 'pending'
        : record.error !== undefined || record.finishedAt === undefined
          ? 'failed'
          : record.checksum !== checksumOf(migration) ? 'changed' : 'applied'
      return {
        id: migration.id,
        ...(migration.description !== undefined ? { description: migration.description } : {}),
        state,
        defined: true,
        reversible: migration.down !== undefined,
        ...(record !== undefined ? { record } : {}),
      }
    })
    for (const record of records.values()) {
      if (!this.migrations.some(migration => migration.id === record._id)) {
        statuses.push({ id: record._id, state: record.error !== undefined ? 'failed' : 'applied', defined: false, reversible: false, record })
      }
    }
    return statuses.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  /** The migrations that run next (never applied, or failed). */
  async pending(): Promise<ResolvedMigration[]> {
    const states = new Map((await this.status()).map(status => [status.id, status.state]))
    return this.migrations.filter(migration => states.get(migration.id) === 'pending' || states.get(migration.id) === 'failed')
  }

  /** Holds the lock while `body` runs; waits for another instance that holds it. */
  private async locked<T>(body: () => Promise<T>): Promise<T> {
    const waitUntil = Date.now() + (this.options.waitMs ?? 600_000)
    for (;;) {
      const lock = await tryLock(this.context.database, MigrationsLock, this.options)
      if (lock !== undefined) {
        try {
          return await body()
        }
        finally {
          await lock.release()
        }
      }
      if (Date.now() > waitUntil) {
        throw new Error('the migrations are run by another instance for too long (lock migrations); try again later')
      }
      await new Promise(resolve => setTimeout(resolve, this.options.pollMs ?? 500))
    }
  }

  private migrationContext(service: DocumentService, session?: ClientSession): MigrationContext {
    const { context } = this
    return {
      db: context.database.db(),
      context,
      collection: <T>(name: string) => createServerCollection<T>(context, name, { user: 'system' }, service),
      ...(session !== undefined ? { session } : {}),
      log: context.logger,
    }
  }

  private async execute(migration: ResolvedMigration, direction: 'up' | 'down'): Promise<void> {
    const step = direction === 'up' ? migration.up : migration.down!
    const run = async () => {
      if (migration.transaction === true) {
        await inTransaction(this.context, (service, session) => Promise.resolve(step(this.migrationContext(service, session))))
      }
      else {
        await step(this.migrationContext(this.context.documents))
      }
    }
    // 2.11.0: a span of the tracing, when it is on
    await (this.context.telemetry !== undefined ? this.context.telemetry.span(`migration ${direction} ${migration.id}`, { 'mongocamp.migration': migration.id }, run) : run())
  }

  /** Applies the pending migrations (up to `to`, inclusive); answers the ids that ran. A failure is recorded and thrown. */
  async up(options: { to?: string } = {}): Promise<string[]> {
    return this.locked(async () => {
      const applied: string[] = []
      const statuses = await this.status()
      for (const status of statuses.filter(entry => entry.state === 'changed')) {
        this.context.logger.warn(`[mongocamp] the migration ${status.id} was changed after it was applied; it is not run again (write a new migration for more changes)`)
      }
      for (const migration of await this.pending()) {
        if (options.to !== undefined && migration.id > options.to) {
          break
        }
        const startedAt = new Date()
        const base = { checksum: checksumOf(migration), startedAt, ...(migration.description !== undefined ? { description: migration.description } : {}) }
        await this.records.replaceOne({ _id: migration.id }, base, { upsert: true })
        try {
          await this.execute(migration, 'up')
        }
        catch (error) {
          const finishedAt = new Date()
          await this.records.replaceOne({ _id: migration.id }, { ...base, finishedAt, durationMs: finishedAt.getTime() - startedAt.getTime(), error: message(error) })
          throw new Error(`the migration ${migration.id} failed: ${message(error)}${migration.source !== undefined ? ` (${migration.source})` : ''}`, { cause: error })
        }
        const finishedAt = new Date()
        await this.records.replaceOne({ _id: migration.id }, { ...base, finishedAt, durationMs: finishedAt.getTime() - startedAt.getTime() })
        this.context.logger.info(`[mongocamp] migration ${migration.id} applied (${finishedAt.getTime() - startedAt.getTime()} ms)`)
        applied.push(migration.id)
      }
      if (options.to === undefined) {
        this.done = true
      }
      return applied
    })
  }

  /** Undoes an applied migration with its `down` and removes its record. */
  async down(id: string): Promise<void> {
    await this.locked(async () => {
      const migration = this.migrations.find(entry => entry.id === id)
      if (migration === undefined) {
        throw MongocampError.notFound(`there is no migration ${id}`)
      }
      if (migration.down === undefined) {
        throw MongocampError.badRequest(`the migration ${id} has no down()`)
      }
      const record = await this.records.findOne({ _id: id })
      if (record === null || record.finishedAt === undefined || record.error !== undefined) {
        throw MongocampError.badRequest(`the migration ${id} is not applied`)
      }
      await this.execute(migration, 'down')
      await this.records.deleteOne({ _id: id })
      this.done = false
      this.context.logger.info(`[mongocamp] migration ${id} undone`)
    })
  }
}
