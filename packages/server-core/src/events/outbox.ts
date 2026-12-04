import { randomBytes } from 'node:crypto'
import type { ClientSession, Collection } from 'mongodb'
import { ObjectId } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import type { EventName, MongocampEvents } from './bus'

/**
 * The transactional outbox (3.1.0, plan 12 phase 31). The events of the writes of a transaction (`server.transaction`, `POST /batch`
 * atomic) were published after the commit from memory: an aborted transaction published nothing, but a crash between the commit and the
 * publishing lost them. Now they are also written to `<AUTH_PREFIX>outbox` in the session of the transaction — committed with the writes
 * or not at all — and after the commit claimed, published and deleted. Entries that a crashed instance left are published by the next
 * dispatch (at the start and every `OUTBOX_INTERVAL`), in the order of their writes.
 *
 * Only events with a listener are written (nobody listens: no extra write). The listeners get the event at least once; webhooks put it
 * on the queue. The user in a stored event has no password hash, api key or MFA state.
 */

export const OutboxCollection = 'outbox'

export interface OutboxEntry {
  _id: ObjectId
  event: EventName
  payload: unknown
  createdAt: Date
  /** The instance that publishes the entry, and since when (a claim older than `OUTBOX_INTERVAL` is taken over). */
  claimedBy?: string
  claimedAt?: Date
}

const UserSecrets = ['password', 'apiKey', 'mfa'] as const

function withoutUserSecrets(user: unknown): unknown {
  if (user === null || typeof user !== 'object') {
    return user
  }
  const copy: Record<string, unknown> = { ...(user as Record<string, unknown>) }
  for (const field of UserSecrets) {
    Reflect.deleteProperty(copy, field)
  }
  return copy
}

/** The payload of an event as stored: without the secrets of its users; functions (if any) cannot be stored and are dropped. */
function storable(payload: unknown): unknown {
  const value = payload as Record<string, unknown>
  return {
    ...value,
    ...('user' in value ? { user: withoutUserSecrets(value['user']) } : {}),
    ...('actedBy' in value ? { actedBy: withoutUserSecrets(value['actedBy']) } : {}),
  }
}

export class Outbox {
  private readonly instance = randomBytes(6).toString('hex')
  private timer: ReturnType<typeof setInterval> | undefined
  private running: Promise<void> | undefined

  constructor(private readonly context: Pick<MongocampContext, 'database' | 'config' | 'events' | 'logger'>, private readonly now: () => number = Date.now) {}

  get collection(): Collection<OutboxEntry> {
    return this.context.database.db().collection<OutboxEntry>(this.context.database.internalCollectionName(OutboxCollection))
  }

  private created: Promise<void> | undefined

  /**
   * The collection exists before the first transaction writes to it: creating a collection inside a transaction fails on some servers
   * and under concurrent transactions. Called outside of a transaction, once.
   */
  ensureCollection(): Promise<void> {
    this.created ??= this.context.database.db().createCollection(this.collection.collectionName).then(() => undefined, () => undefined)
    return this.created
  }

  private get intervalMs(): number {
    return this.context.config.number(ConfigKeys.OutboxInterval)
  }

  /**
   * Publishes what crashed instances left, every `OUTBOX_INTERVAL` (left entries are older than that, so nothing waits longer than two
   * intervals). The first dispatch is not at once: a read right at the start, in parallel with the first transaction of the server, made
   * that transaction fail on a replica set ("start a new transaction at the active transaction number", seen with driver 7.9).
   */
  start(): void {
    this.timer = setInterval(() => void this.dispatchLeft(), this.intervalMs)
    this.timer.unref?.()
  }

  async stop(): Promise<void> {
    clearInterval(this.timer)
    await this.running
  }

  /** Whether an event of a collection has a listener: only those are written. */
  wanted(name: EventName, payload: unknown): boolean {
    const collection = (payload as { collectionName?: unknown }).collectionName
    return this.context.events.has(name, typeof collection === 'string' ? collection : undefined)
  }

  /** Writes the events of a transaction in its session (before the commit); answers the ids. */
  async write(events: Array<{ name: EventName, payload: unknown }>, session: ClientSession): Promise<ObjectId[]> {
    const entries = events.filter(event => this.wanted(event.name, event.payload)).map((event): OutboxEntry => ({
      _id: new ObjectId(),
      event: event.name,
      payload: storable(event.payload),
      createdAt: new Date(this.now()),
    }))
    if (entries.length > 0) {
      await this.collection.insertMany(entries, { session })
    }
    return entries.map(entry => entry._id)
  }

  /** Claims an entry for this instance; false when another one has it (or it is gone). */
  private async claim(id: ObjectId): Promise<boolean> {
    const now = new Date(this.now())
    const stale = new Date(now.getTime() - this.intervalMs)
    const claimed = await this.collection.updateOne(
      { _id: id, $or: [{ claimedAt: { $exists: false } }, { claimedAt: { $lt: stale } }] },
      { $set: { claimedBy: this.instance, claimedAt: now } },
    )
    return claimed.modifiedCount === 1
  }

  /**
   * After the commit: publishes the events of the transaction from memory (the stored payload lost nothing a listener needs) and deletes
   * their entries; an entry another instance claimed in between is left to it.
   */
  async dispatch(ids: ObjectId[], publish: Array<() => void>): Promise<void> {
    if (ids.length === 0) {
      publish.forEach(run => run())
      return
    }
    const claimed = await Promise.all(ids.map(id => this.claim(id)))
    // the events without an entry (no listener at the time) and the claimed ones
    if (claimed.every(Boolean)) {
      publish.forEach(run => run())
      await this.collection.deleteMany({ _id: { $in: ids }, claimedBy: this.instance })
      return
    }
    // a rare race with a recovery of another instance: publish only the stored entries this instance claimed, from the database
    for (const [index, id] of ids.entries()) {
      if (claimed[index] === true) {
        await this.publishStored(id)
      }
    }
  }

  private async publishStored(id: ObjectId): Promise<void> {
    const entry = await this.collection.findOne({ _id: id, claimedBy: this.instance })
    if (entry !== null) {
      this.context.events.publish(entry.event, entry.payload as MongocampEvents[typeof entry.event])
      await this.collection.deleteOne({ _id: id, claimedBy: this.instance })
    }
  }

  /** Publishes the entries older than the interval that nobody published (a crash after the commit), in the order of their writes. */
  dispatchLeft(): Promise<void> {
    this.running ??= (async () => {
      try {
        const before = new Date(this.now() - this.intervalMs)
        const left = await this.collection.find({ createdAt: { $lt: before } }, { projection: { _id: 1 } }).sort({ _id: 1 }).limit(1000).toArray()
        for (const { _id } of left) {
          if (await this.claim(_id)) {
            await this.publishStored(_id)
          }
        }
        if (left.length > 0) {
          this.context.logger.info(`[mongocamp] published ${left.length} events of the outbox that were left after a commit`)
        }
      }
      catch (error) {
        this.context.logger.error('[mongocamp] the outbox could not be published', error)
      }
      finally {
        this.running = undefined
      }
    })()
    return this.running
  }
}
