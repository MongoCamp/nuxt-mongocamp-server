import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import type { MigrationDefinition } from '../migrations/definition'
import type { RunnerOptions } from '../migrations/runner'
import { MigrationRunner } from '../migrations/runner'
import type { SeedDefinition } from '../migrations/seeds'
import { checkSeed, runSeeds } from '../migrations/seeds'
import { MongocampMetrics } from './metrics'
import { enableRequestLogging } from './request-logging'

/**
 * An optional part of the server that a host switches on with `server.use(...)`, typically from a Nitro plugin on the hook
 * `mongocamp:ready`. `setup` starts it and answers the function that stops it (called by `server.close()`).
 */
export interface MongocampFeature {
  name: string
  setup: (context: MongocampContext) => Promise<() => void | Promise<void>> | (() => void | Promise<void>)
}

/** Every request as a document of `<AUTH_PREFIX>request_logging`. */
export function requestLogging(): MongocampFeature {
  return { name: 'requestLogging', setup: context => enableRequestLogging(context) }
}

/** `/system/monitoring/{runtime,system,mongodb,events,prometheus}` and the snapshots of `LOGGING_METRICS_MONGODB_*`. */
export function metrics(): MongocampFeature {
  return {
    name: 'metrics',
    setup: (context) => {
      const created = new MongocampMetrics(context)
      context.metrics = created
      created.startPersistence()
      return () => {
        created.close()
        context.metrics = undefined
      }
    },
  }
}

/**
 * Migrations (2.11.0): registers them (`GET /system/migrations`, `mongocamp migrate`) and, by `MIGRATIONS_ON_START` (default `run`),
 * applies the pending ones before the feature is ready — the scheduled jobs of this instance wait for them. `check` refuses to start
 * with pending migrations, `off` only registers them. A failed migration stops the start (the error of `server.use`).
 */
export function migrations(definitions: readonly MigrationDefinition[], options: RunnerOptions = {}): MongocampFeature {
  return {
    name: 'migrations',
    setup: async (context) => {
      const runner = new MigrationRunner(context, definitions, options)
      const mode = context.config.string(ConfigKeys.MigrationsOnStart)
      if (mode !== 'run' && mode !== 'check' && mode !== 'off') {
        throw new Error(`${ConfigKeys.MigrationsOnStart} must be run, check or off: ${mode}`)
      }
      if (mode === 'check') {
        const pending = await runner.pending()
        if (pending.length > 0) {
          throw new Error(`there are pending migrations (${pending.map(migration => migration.id).join(', ')}); run them with mongocamp migrate up (${ConfigKeys.MigrationsOnStart}=check)`)
        }
        runner.done = true
      }
      else if (mode === 'run') {
        const resume = context.jobs.suspend()
        try {
          await runner.up()
        }
        finally {
          resume()
        }
      }
      else {
        // off: the operator runs them; the readiness does not wait
        runner.done = true
      }
      context.migrations = runner
      return () => {
        if (context.migrations === runner) {
          context.migrations = undefined
        }
      }
    },
  }
}

/**
 * Seeds (2.11.0): upserts their documents by key at the start when `SEED_ON_START` is true (the Nuxt module sets it in development);
 * otherwise nothing. `mongocamp seed` runs them on request.
 */
export function seeds(definitions: readonly SeedDefinition[]): MongocampFeature {
  return {
    name: 'seeds',
    setup: async (context) => {
      for (const definition of definitions) {
        checkSeed(definition)
      }
      if (context.config.boolean(ConfigKeys.SeedOnStart)) {
        const results = await runSeeds(context, definitions)
        const changed = results.filter(result => result.inserted + result.updated > 0)
        if (changed.length > 0) {
          context.logger.info(`[mongocamp] seeds: ${changed.map(result => `${result.collection} +${result.inserted} ~${result.updated}`).join(', ')}`)
        }
      }
      return () => {}
    },
  }
}
