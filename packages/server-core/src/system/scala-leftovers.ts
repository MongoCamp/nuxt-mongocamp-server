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
 */

/** The expression the Scala server stored for the token cleanup (Quartz syntax). */
export const QuartzCleanUpExpression = '0 0/5 * ? * * *'

export interface ScalaLeftovers {
  droppedCollections: string[]
  removedTokenEntries: number
  rewrittenJobs: number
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
  return { droppedCollections, removedTokenEntries: tokens.deletedCount, rewrittenJobs: jobs.modifiedCount }
}
