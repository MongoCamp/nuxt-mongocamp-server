import { collectionNames } from '../collections/names'
import type { MongocampDatabase } from '../database'
import { CleanUpTokenJob } from '../jobs/scheduler'

/**
 * A one-time cleanup of what the Scala server left in the database, only with `MIGRATION_DROP_SCALA_LEFTOVERS=true` (2.0.0 removed every
 * code path that read these data at each start):
 * - the collections of the Quartz job store (`<AUTH_PREFIX>jobs_*`), which this server never reads
 * - token cache entries that hold the token itself (written by the Scala server and before 1.9.2) instead of its SHA-256: no token is
 *   found by them anymore
 * - the Quartz expression of the token cleanup job (`0 0/5 * ? * * *`), which croner cannot read: the job would never run
 * - the stored values of the settings of the JVM plugin system (`PLUGINS_*`, `HTTP_CLIENT_HEADERS`), removed in 2.1.0
 */

/** The expression the Scala server stored for the token cleanup (Quartz syntax). */
export const QuartzCleanUpExpression = '0 0/5 * ? * * *'

/** The settings of the plugin system of the Scala server; 2.1.0 removed them. */
export const RemovedPluginSettings = ['PLUGINS_IGNORED', 'PLUGINS_URLS', 'PLUGINS_DIRECTORY', 'PLUGINS_MODULES', 'PLUGINS_MAVEN_REPOSITORIES', 'HTTP_CLIENT_HEADERS']

export interface ScalaLeftovers {
  droppedCollections: string[]
  removedTokenEntries: number
  rewrittenJobs: number
  removedSettings: number
}

export async function dropScalaLeftovers(database: MongocampDatabase): Promise<ScalaLeftovers> {
  const db = database.db()
  const quartzPrefix = database.internalCollectionName('jobs_')
  const droppedCollections = (await collectionNames(db)).filter(name => name.startsWith(quartzPrefix))
  for (const name of droppedCollections) {
    await db.collection(name).drop()
  }
  const tokens = await db.collection(database.internalCollectionName('token_cache')).deleteMany({ token: { $not: /^[0-9a-f]{64}$/ } })
  const { group, name } = CleanUpTokenJob
  const jobs = await db.collection(database.internalCollectionName('jobs'))
    .updateOne({ group, name, cronExpression: QuartzCleanUpExpression }, { $set: { cronExpression: CleanUpTokenJob.cronExpression } })
  const settings = await db.collection(database.internalCollectionName('configuration')).deleteMany({ key: { $in: RemovedPluginSettings } })
  return { droppedCollections, removedTokenEntries: tokens.deletedCount, rewrittenJobs: jobs.modifiedCount, removedSettings: settings.deletedCount }
}
