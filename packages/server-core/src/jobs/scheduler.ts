import type { MongocampLogger } from '../logger'
import { consoleLogger } from '../logger'
import { Cron } from 'croner'
import type { Collection, Document } from 'mongodb'
import { MongoServerError } from 'mongodb'
import type { Schemas } from '../api-types'
import type { UserInformation } from '../auth/model'
import type { MongocampDatabase } from '../database'
import type { EventBus } from '../events/bus'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'

/**
 * Jobs (`JobPlugin.scala`, `JobRoutes.scala`) on croner. A job is a document `JobConfig` in `<AUTH_PREFIX>jobs`; its `className` names a
 * handler of the registry (the Scala server loaded JVM classes). Cron expressions use the syntax of croner: 5, 6 or 7 fields (seconds and
 * year optional), steps as `* /5` without the space, `L`, `W`, `#`, nicknames like `@daily`; 0 is Sunday.
 *
 * Differences to the Scala server (Quartz, clustered JDBC job store in `mc_jobs_*`): the Quartz tables are not read, Quartz expressions
 * like `0 0/5 * ? * * *` are not accepted (`MIGRATION_DROP_SCALA_LEFTOVERS` rewrites the one of the token cleanup), and every instance with an active scheduler runs the jobs (the handlers must allow that, the
 * token cleanup does). Changes of another instance are read with the refresh.
 */

export type JobConfig = Schemas['JobConfig']
export type JobInformation = Schemas['JobInformation']

export interface JobRun {
  config: JobConfig
  /** When the run started; `manual` for `POST /system/jobs/{group}/{name}`. */
  startedAt: Date
  manual: boolean
}

export type JobHandler = (run: JobRun) => void | Promise<void>

export const DefaultJobGroup = 'Default'
export const DefaultJobPriority = 1
export const CleanUpTokenJobClass = 'dev.mongocamp.server.jobs.CleanUpTokenJob'
/** The token cleanup that the server registers itself, every five minutes. */
export const CleanUpTokenJob: JobConfig = { name: 'CleanUpTokenJob', className: CleanUpTokenJobClass, description: '', cronExpression: '0 */5 * * * *', group: 'CleanUp', priority: 10 }

export interface SchedulerOptions {
  /** Runs the jobs on their schedule; without it the jobs are kept, listed and can be run by request. */
  enabled: boolean
  /** Interval in milliseconds to read the changes of other instances, `false` for none. */
  refresh: number | false
}

interface Entry {
  config: JobConfig
  cron?: Cron
  /** Why the job has no schedule (unknown handler, invalid expression). */
  problem?: string
  lastRun?: Date | undefined
}

const keyOf = (group: string, name: string) => `${group}\u0000${name}`

/** Throws for an expression croner does not accept. */
export function checkCronExpression(expression: string): void {
  try {
    new Cron(expression, { paused: true })
  }
  catch (error) {
    throw MongocampError.badRequest(`invalid cron expression '${expression}': ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** The simple name of a class name (`dev.mongocamp.server.jobs.CleanUpTokenJob` → `CleanUpTokenJob`). */
export function simpleClassName(className: string): string {
  return className.slice(className.lastIndexOf('.') + 1)
}

function sameConfig(a: JobConfig, b: JobConfig): boolean {
  return a.className === b.className && a.cronExpression === b.cronExpression && a.description === b.description && a.priority === b.priority
}

export class JobScheduler {
  private readonly entries = new Map<string, Entry>()
  private timer: ReturnType<typeof setInterval> | undefined
  /** Scheduled runs are skipped while this is above 0 (2.11.0: migrations at the start run before the jobs). */
  private suspended = 0

  constructor(
    private readonly database: MongocampDatabase,
    private readonly events: EventBus,
    private readonly handlers: Map<string, JobHandler>,
    private readonly options: SchedulerOptions,
    private readonly logger: MongocampLogger = consoleLogger,
  ) {}

  get collection(): Collection {
    return this.database.db().collection(this.database.internalCollectionName('jobs'))
  }

  async initialize(): Promise<void> {
    await this.collection.createIndex({ group: 1, name: 1 }, { unique: true })
    const { group, name } = CleanUpTokenJob
    await this.collection.updateOne({ group, name }, { $setOnInsert: { ...CleanUpTokenJob } }, { upsert: true })
    await this.refresh()
    if (this.options.refresh !== false) {
      this.timer = setInterval(() => {
        this.refresh().catch(error => this.logger.error('could not read the jobs', error))
      }, this.options.refresh)
      this.timer.unref?.()
    }
  }

  /** Reads the stored jobs and brings the schedules in line: new ones are added, changed ones rescheduled, removed ones stopped. */
  async refresh(): Promise<void> {
    const stored = (await this.collection.find({ className: { $type: 'string' } }).toArray()).map(toConfig)
    const keys = new Set(stored.map(config => keyOf(config.group, config.name)))
    for (const [key, entry] of this.entries) {
      if (!keys.has(key)) {
        entry.cron?.stop()
        this.entries.delete(key)
      }
    }
    for (const config of stored) {
      const existing = this.entries.get(keyOf(config.group, config.name))
      if (!existing || !sameConfig(existing.config, config)) {
        this.schedule(config, existing?.lastRun)
      }
    }
  }

  private schedule(config: JobConfig, lastRun?: Date): Entry {
    const key = keyOf(config.group, config.name)
    this.entries.get(key)?.cron?.stop()
    const entry: Entry = { config, lastRun }
    this.entries.set(key, entry)
    const handler = this.handlers.get(config.className)
    if (!handler) {
      entry.problem = `the class ${config.className} is not available`
      return entry
    }
    try {
      entry.cron = new Cron(config.cronExpression, { paused: !this.options.enabled, protect: true, unref: true }, () => this.run(entry, false))
    }
    catch (error) {
      entry.problem = `the cron expression is invalid: ${error instanceof Error ? error.message : String(error)}`
    }
    return entry
  }

  /**
   * Skips the scheduled runs until the returned function is called (2.11.0): the migrations of the start run before any job. Runs by
   * request (`POST /system/jobs/...`) are not held back.
   */
  suspend(): () => void {
    this.suspended += 1
    let resumed = false
    return () => {
      if (!resumed) {
        resumed = true
        this.suspended -= 1
      }
    }
  }

  private async run(entry: Entry, manual: boolean): Promise<void> {
    const handler = this.handlers.get(entry.config.className)
    if (!handler || (!manual && this.suspended > 0)) {
      return
    }
    const startedAt = new Date()
    entry.lastRun = startedAt
    let failure: unknown
    try {
      await handler({ config: entry.config, startedAt, manual })
    }
    catch (error) {
      failure = error
      this.logger.error(`job ${entry.config.name} in group ${entry.config.group} failed`, error)
    }
    this.events.publish('job:executed', {
      jobName: entry.config.name,
      jobGroup: entry.config.group,
      className: entry.config.className,
      durationMillis: Date.now() - startedAt.getTime(),
      ...(failure !== undefined ? { error: failure } : {}),
    })
  }

  private information(entry: Entry): JobInformation {
    const { config } = entry
    const next = entry.cron?.nextRun() ?? null
    let scheduleInformation: string | null = null
    if (entry.problem || !next) {
      scheduleInformation = `Job \`${config.name}\` in group \`${config.group}\` is not scheduled${entry.problem ? `: ${entry.problem}` : '.'}`
    }
    else if (!this.options.enabled) {
      scheduleInformation = `Job \`${config.name}\` in group \`${config.group}\` is not run on its schedule by this instance, the scheduler is disabled.`
    }
    return {
      name: config.name,
      group: config.group,
      jobClassName: config.className,
      description: config.description.trim() === '' ? null : config.description,
      cronExpression: config.cronExpression,
      priority: config.priority,
      lastScheduledFireTime: entry.lastRun?.toISOString() ?? null,
      nextScheduledFireTime: next?.toISOString() ?? null,
      scheduleInformation,
      // the spec declares these fields optional, the API answers `null` (as the Scala server did): the generated type has no `null`
    } as unknown as JobInformation
  }

  list(): JobInformation[] {
    return [...this.entries.values()]
      .sort((a, b) => a.config.group.localeCompare(b.config.group) || a.config.name.localeCompare(b.config.name))
      .map(entry => this.information(entry))
  }

  /**
   * Adds the handler of a class name at runtime (a host that gets the server after its start, e.g. a Nuxt application through
   * `useMongocampCore()`). The stored jobs of that class are scheduled now; the returned function removes the handler again and stops them.
   */
  registerHandler(className: string, handler: JobHandler): () => void {
    this.handlers.set(className, handler)
    this.rescheduleClass(className)
    return () => {
      if (this.handlers.get(className) === handler) {
        this.handlers.delete(className)
        this.rescheduleClass(className)
      }
    }
  }

  private rescheduleClass(className: string): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.config.className === className) {
        this.schedule(entry.config, entry.lastRun)
      }
    }
  }

  classes(): string[] {
    return [...this.handlers.keys()].sort()
  }

  /** Checks the class and the expression; an empty name is the simple name of the class (`addJob`). */
  private checked(config: JobConfig): JobConfig {
    if (!this.handlers.has(config.className)) {
      throw new MongocampError(`${config.className} for ${config.name} with group ${config.group} not found.`, 404, ErrorCodes.jobClassNotFound)
    }
    checkCronExpression(config.cronExpression)
    return { ...config, name: config.name.trim() === '' ? simpleClassName(config.className) : config.name }
  }

  private async insert(config: JobConfig): Promise<void> {
    try {
      await this.collection.insertOne({ ...config })
    }
    catch (error) {
      if (error instanceof MongoServerError && error.code === 11000) {
        throw new MongocampError(`${config.name} with group ${config.group} is already added.`, 412, ErrorCodes.jobAlreadyAdded)
      }
      throw error
    }
  }

  async add(config: JobConfig, user: UserInformation): Promise<JobInformation> {
    const job = this.checked(config)
    await this.insert(job)
    const entry = this.schedule(job)
    this.events.publish('job:create', { user, jobConfig: job })
    return this.information(entry)
  }

  async update(group: string, name: string, config: JobConfig, user: UserInformation): Promise<JobInformation> {
    if (!(await this.collection.findOne({ group, name }))) {
      throw new MongocampError(`${name} with group ${group} does not exists.`, 404, ErrorCodes.jobCouldNotFound)
    }
    const job = this.checked(config)
    const sameKey = job.group === group && job.name === name
    if (!sameKey && (await this.collection.findOne({ group: job.group, name: job.name }))) {
      throw new MongocampError(`${job.name} with group ${job.group} is already added.`, 412, ErrorCodes.jobAlreadyAdded)
    }
    if (sameKey) {
      await this.collection.replaceOne({ group, name }, { ...job })
    }
    else {
      await this.insert(job)
      await this.collection.deleteOne({ group, name })
      this.entries.get(keyOf(group, name))?.cron?.stop()
      this.entries.delete(keyOf(group, name))
    }
    const entry = this.schedule(job)
    this.events.publish('job:update', { user, jobName: name, jobGroup: group, jobConfig: job })
    return this.information(entry)
  }

  async delete(group: string, name: string, user: UserInformation): Promise<boolean> {
    const result = await this.collection.deleteOne({ group, name })
    const key = keyOf(group, name)
    this.entries.get(key)?.cron?.stop()
    this.entries.delete(key)
    if (result.deletedCount === 0) {
      // 2.0.0; 1.x answered false
      throw new MongocampError(`${name} with group ${group} not found`, 404, ErrorCodes.jobCouldNotFound)
    }
    this.events.publish('job:delete', { user, jobName: name, jobGroup: group })
    return true
  }

  /** Starts a run now and answers without waiting for its end (`triggerJob`). */
  execute(group: string, name: string): boolean {
    const entry = this.entries.get(keyOf(group, name))
    if (!entry || !this.handlers.has(entry.config.className)) {
      throw new MongocampError(`${name} with group ${group} not found`, 404, ErrorCodes.jobCouldNotFound)
    }
    void this.run(entry, true)
    return true
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    for (const entry of this.entries.values()) {
      entry.cron?.stop()
    }
  }
}

function toConfig(document: Document): JobConfig {
  const priority = Number(document.priority?.valueOf?.() ?? document.priority)
  return {
    name: String(document.name ?? ''),
    className: String(document.className),
    description: String(document.description ?? ''),
    cronExpression: String(document.cronExpression ?? ''),
    group: String(document.group ?? DefaultJobGroup),
    priority: Number.isFinite(priority) ? priority : DefaultJobPriority,
  }
}
