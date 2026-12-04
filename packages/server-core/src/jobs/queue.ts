import { randomBytes } from 'node:crypto'
import type { Collection, Filter } from 'mongodb'
import { MongoServerError, ObjectId } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import type { ConfigStore } from '../config/store'
import type { MongocampDatabase } from '../database'
import type { EventBus } from '../events/bus'
import type { MongocampLogger } from '../logger'

/**
 * A durable job queue in MongoDB (3.0.0, plan 12 phase 29): one-off jobs next to the cron jobs of the scheduler.
 *
 *   server.queue.handle('sendMail', async ({ payload }) => { await mailer.send(payload) })
 *   await server.enqueue('sendMail', { to: 'ada@example.org' }, { delay: '5m', retries: 5, key: 'welcome:ada' })
 *
 * - A job is a document of `<AUTH_PREFIX>queue`. Every instance with a handler for its name may run it; a worker claims it atomically
 *   (`findOneAndUpdate` with a lease), so a job runs once even with several instances. The lease is renewed while it runs; a job whose
 *   lease ran out (a crashed instance) is claimed again.
 * - A failed run is retried after a backoff (exponential by default) until its attempts are used up; then it stays as `failed` (dead
 *   letter) until an administrator retries or deletes it. Done jobs are removed after `QUEUE_KEEP_DONE`.
 * - `key` dedupes: while a job with the key is pending or running, enqueueing it again answers the existing job.
 * - The worker of an instance runs only when it has handlers (and `QUEUE_WORKER` is on); enqueueing works on every instance.
 */

export const QueueCollection = 'queue'

export type QueuedJobState = 'pending' | 'running' | 'done' | 'failed'

export interface Backoff {
  type: 'exponential' | 'fixed'
  /** The first wait (exponential: doubled per attempt). */
  delayMs: number
}

export interface QueuedJobDocument {
  _id: ObjectId
  name: string
  payload: unknown
  state: QueuedJobState
  /** Set while the job is pending or running: the dedupe of `key` holds only then. */
  active?: true
  key?: string
  runAt: Date
  attempts: number
  maxAttempts: number
  backoff: Backoff
  lockedUntil?: Date
  lockedBy?: string
  lastError?: string
  createdAt: Date
  updatedAt: Date
  finishedAt?: Date
}

/** A job as the API answers it. */
export interface QueuedJob {
  id: string
  name: string
  payload: unknown
  state: QueuedJobState
  key?: string
  runAt: string
  attempts: number
  maxAttempts: number
  lastError?: string
  createdAt: string
  finishedAt?: string
}

export interface EnqueueOptions {
  /** Wait before the first run: milliseconds or a duration (`5m`). */
  delay?: number | string
  /** The time of the first run. */
  runAt?: Date
  /** Runs after a failure (default 3, so 4 attempts). */
  retries?: number
  backoff?: Partial<Backoff>
  /** A dedupe key: a pending or running job with it is answered instead of a new one. */
  key?: string
}

export interface QueueJobContext<P = unknown> {
  id: string
  name: string
  payload: P
  /** 1 for the first run. */
  attempt: number
  maxAttempts: number
}

export type QueueHandler<P = unknown> = (job: QueueJobContext<P>) => Promise<void> | void

const DefaultBackoff: Backoff = { type: 'exponential', delayMs: 1000 }
const MaxBackoffMs = 3_600_000

export function backoffDelay(backoff: Backoff, attempt: number): number {
  const delay = backoff.type === 'fixed' ? backoff.delayMs : backoff.delayMs * 2 ** Math.max(0, attempt - 1)
  return Math.min(delay, MaxBackoffMs)
}

function isDuplicateKey(error: unknown): boolean {
  return error instanceof MongoServerError && Number(error.code) === 11000
}

export function queuedJobJson(job: QueuedJobDocument): QueuedJob {
  return {
    id: job._id.toHexString(),
    name: job.name,
    payload: job.payload,
    state: job.state,
    ...(job.key !== undefined ? { key: job.key } : {}),
    runAt: job.runAt.toISOString(),
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    ...(job.lastError !== undefined ? { lastError: job.lastError } : {}),
    createdAt: job.createdAt.toISOString(),
    ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt.toISOString() } : {}),
  }
}

export class JobQueue {
  private readonly handlers = new Map<string, QueueHandler>()
  private readonly instance = randomBytes(6).toString('hex')
  private timer: ReturnType<typeof setTimeout> | undefined
  private running = 0
  private stopped = false
  private indexes: Promise<void> | undefined
  private readonly idle: Array<() => void> = []

  constructor(
    private readonly database: MongocampDatabase,
    private readonly config: ConfigStore,
    private readonly events: EventBus,
    private readonly logger: MongocampLogger,
    private readonly parseDelay: (value: string) => number | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  get collection(): Collection<QueuedJobDocument> {
    return this.database.db().collection<QueuedJobDocument>(this.database.internalCollectionName(QueueCollection))
  }

  /** The indexes, once: claim order, dedupe of active keys, removal of done jobs. */
  ensureIndexes(): Promise<void> {
    this.indexes ??= (async () => {
      await this.collection.createIndex({ state: 1, runAt: 1 })
      await this.collection.createIndex({ state: 1, lockedUntil: 1 })
      await this.collection.createIndex({ key: 1 }, { unique: true, partialFilterExpression: { active: true, key: { $type: 'string' } } })
      await this.collection.createIndex({ finishedAt: 1 }, { expireAfterSeconds: Math.max(60, Math.floor(this.config.number(ConfigKeys.QueueKeepDone) / 1000)), partialFilterExpression: { state: 'done' } })
    })()
    return this.indexes
  }

  /** Adds a job; with `key`, an active job with the key is answered instead. */
  async enqueue(name: string, payload: unknown = null, options: EnqueueOptions = {}): Promise<QueuedJob> {
    if (typeof name !== 'string' || name.trim() === '') {
      throw new TypeError('a queued job needs a name')
    }
    await this.ensureIndexes()
    const now = new Date(this.now())
    const delay = typeof options.delay === 'string' ? this.parseDelay(options.delay) : options.delay
    if (options.delay !== undefined && (delay === undefined || !Number.isFinite(delay) || delay < 0)) {
      throw new TypeError(`the delay of a queued job must be milliseconds or a duration like 5m: ${String(options.delay)}`)
    }
    const retries = options.retries ?? 3
    if (!Number.isInteger(retries) || retries < 0) {
      throw new TypeError(`the retries of a queued job must be a whole number >= 0: ${String(options.retries)}`)
    }
    const job: QueuedJobDocument = {
      _id: new ObjectId(),
      name,
      payload,
      state: 'pending',
      active: true,
      ...(options.key !== undefined ? { key: options.key } : {}),
      runAt: options.runAt ?? new Date(now.getTime() + (delay ?? 0)),
      attempts: 0,
      maxAttempts: retries + 1,
      backoff: { ...DefaultBackoff, ...options.backoff },
      createdAt: now,
      updatedAt: now,
    }
    try {
      await this.collection.insertOne(job)
    }
    catch (error) {
      if (options.key !== undefined && isDuplicateKey(error)) {
        const existing = await this.collection.findOne({ key: options.key, active: true })
        if (existing !== null) {
          return queuedJobJson(existing)
        }
      }
      throw error
    }
    this.wake()
    return queuedJobJson(job)
  }

  /** Registers the handler of a job name; the worker of this instance starts with the first one. Returns a function that removes it. */
  handle<P = unknown>(name: string, handler: QueueHandler<P>): () => void {
    this.handlers.set(name, handler as QueueHandler)
    this.start()
    return () => {
      if (this.handlers.get(name) === handler) {
        this.handlers.delete(name)
      }
    }
  }

  private get workerEnabled(): boolean {
    return this.config.boolean(ConfigKeys.QueueWorker) && this.handlers.size > 0 && !this.stopped
  }

  private start(): void {
    if (this.workerEnabled && this.timer === undefined) {
      this.schedule(0)
    }
  }

  private schedule(millis: number): void {
    if (this.stopped) {
      return
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.poll()
    }, millis)
    this.timer.unref?.()
  }

  /** A new job of this instance runs without waiting for the next poll. */
  private wake(): void {
    if (this.workerEnabled && this.running < this.concurrency) {
      this.schedule(0)
    }
  }

  private get concurrency(): number {
    return Math.max(1, this.config.number(ConfigKeys.QueueConcurrency))
  }

  private get leaseMs(): number {
    return this.config.number(ConfigKeys.QueueLease)
  }

  /** Claims and runs jobs while there are free slots, then waits for the poll interval. */
  private async poll(): Promise<void> {
    if (!this.workerEnabled) {
      return
    }
    try {
      await this.ensureIndexes()
      while (this.workerEnabled && this.running < this.concurrency) {
        const job = await this.claim()
        if (job === undefined) {
          break
        }
        this.running += 1
        void this.run(job).finally(() => {
          this.running -= 1
          if (this.running === 0) {
            this.idle.splice(0).forEach(resolve => resolve())
          }
          this.wake()
        })
      }
    }
    catch (error) {
      this.logger.error('[mongocamp] the job queue could not claim a job', error)
    }
    this.schedule(this.config.number(ConfigKeys.QueuePollInterval))
  }

  /** The next due job of a known name: pending and due, or running with a lease that ran out (a crashed instance). */
  async claim(): Promise<QueuedJobDocument | undefined> {
    const now = new Date(this.now())
    const names = [...this.handlers.keys()]
    if (names.length === 0) {
      return undefined
    }
    const due: Filter<QueuedJobDocument> = {
      name: { $in: names },
      $or: [{ state: 'pending', runAt: { $lte: now } }, { state: 'running', lockedUntil: { $lt: now } }],
    }
    const claimed = await this.collection.findOneAndUpdate(
      due,
      { $set: { state: 'running', lockedUntil: new Date(now.getTime() + this.leaseMs), lockedBy: this.instance, updatedAt: now }, $inc: { attempts: 1 } },
      { sort: { runAt: 1 }, returnDocument: 'after' },
    )
    return claimed ?? undefined
  }

  private async run(job: QueuedJobDocument): Promise<void> {
    const handler = this.handlers.get(job.name)
    const mine = { _id: job._id, lockedBy: this.instance, state: 'running' as const }
    // the lease is renewed while the handler runs
    const heartbeat = setInterval(() => {
      this.collection.updateOne(mine, { $set: { lockedUntil: new Date(this.now() + this.leaseMs) } }).catch(() => undefined)
    }, Math.max(1000, Math.floor(this.leaseMs / 3)))
    heartbeat.unref?.()
    try {
      if (handler === undefined) {
        throw new Error(`no handler for the job ${job.name}`)
      }
      await handler({ id: job._id.toHexString(), name: job.name, payload: job.payload, attempt: job.attempts, maxAttempts: job.maxAttempts })
      const now = new Date(this.now())
      await this.collection.updateOne(mine, { $set: { state: 'done', finishedAt: now, updatedAt: now }, $unset: { active: '', lockedUntil: '', lockedBy: '' } })
      this.events.publish('queue:done', { job: queuedJobJson({ ...job, state: 'done', finishedAt: now }) })
    }
    catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000)
      const now = new Date(this.now())
      if (job.attempts < job.maxAttempts) {
        await this.collection.updateOne(mine, {
          $set: { state: 'pending', runAt: new Date(now.getTime() + backoffDelay(job.backoff, job.attempts)), lastError: message, updatedAt: now },
          $unset: { lockedUntil: '', lockedBy: '' },
        })
      }
      else {
        await this.collection.updateOne(mine, { $set: { state: 'failed', lastError: message, finishedAt: now, updatedAt: now }, $unset: { active: '', lockedUntil: '', lockedBy: '' } })
        this.logger.warn(`[mongocamp] the queued job ${job.name} (${job._id.toHexString()}) failed ${job.attempts} times and stays failed: ${message}`)
        this.events.publish('queue:failed', { job: queuedJobJson({ ...job, state: 'failed', lastError: message, finishedAt: now }) })
      }
    }
    finally {
      clearInterval(heartbeat)
    }
  }

  async list(filter: { state?: QueuedJobState | undefined, name?: string | undefined }, skip: number, limit: number): Promise<{ jobs: QueuedJob[], total: number }> {
    const query: Filter<QueuedJobDocument> = {
      ...(filter.state !== undefined ? { state: filter.state } : {}),
      ...(filter.name !== undefined ? { name: filter.name } : {}),
    }
    const [jobs, total] = await Promise.all([
      this.collection.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
      this.collection.countDocuments(query),
    ])
    return { jobs: jobs.map(queuedJobJson), total }
  }

  /** The number of jobs per state (DevTools). */
  async counts(): Promise<Record<QueuedJobState, number>> {
    const rows = await this.collection.aggregate<{ _id: QueuedJobState, n: number }>([{ $group: { _id: '$state', n: { $sum: 1 } } }]).toArray()
    const counts: Record<QueuedJobState, number> = { pending: 0, running: 0, done: 0, failed: 0 }
    for (const row of rows) {
      counts[row._id] = row.n
    }
    return counts
  }

  /** A failed job runs again with all its attempts; false when there is no failed job with the id. */
  async retry(id: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) {
      return false
    }
    const now = new Date(this.now())
    try {
      const result = await this.collection.updateOne(
        { _id: new ObjectId(id), state: 'failed' },
        { $set: { state: 'pending', active: true, attempts: 0, runAt: now, updatedAt: now }, $unset: { finishedAt: '' } },
      )
      this.wake()
      return result.modifiedCount === 1
    }
    catch (error) {
      // another active job has the key now
      if (isDuplicateKey(error)) {
        return false
      }
      throw error
    }
  }

  /** 3.1.0: whether the job with the id is running (a delete answers 409 then, not 404). */
  async isRunning(id: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) {
      return false
    }
    return await this.collection.countDocuments({ _id: new ObjectId(id), state: 'running' }, { limit: 1 }) === 1
  }

  /** Deletes a job that is not running; false when there is none. */
  async delete(id: string): Promise<boolean> {
    if (!ObjectId.isValid(id)) {
      return false
    }
    const result = await this.collection.deleteOne({ _id: new ObjectId(id), state: { $ne: 'running' } })
    return result.deletedCount === 1
  }

  /** Stops the worker; waits for the jobs of this instance that are running (at most `waitMs`). */
  async close(waitMs = 10_000): Promise<void> {
    this.stopped = true
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.running > 0) {
      await Promise.race([new Promise<void>(resolve => this.idle.push(resolve)), new Promise(resolve => setTimeout(resolve, waitMs).unref?.())])
    }
  }
}
