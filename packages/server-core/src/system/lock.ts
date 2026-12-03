import { randomBytes } from 'node:crypto'
import type { Collection } from 'mongodb'
import { MongoServerError } from 'mongodb'
import type { MongocampDatabase } from '../database'

/**
 * A lock with a lease in MongoDB (2.11.0), for work that must run once across the instances of an application (migrations, backups): a
 * document `{ _id: name, owner, expiresAt }` in `<AUTH_PREFIX>locks`. The holder renews the lease by a heartbeat; a lease that ran out
 * (an instance that died) is taken over by the next one that asks.
 */

export const LocksCollection = 'locks'

export interface LockDocument {
  _id: string
  owner: string
  acquiredAt: Date
  expiresAt: Date
}

export interface HeldLock {
  readonly name: string
  readonly owner: string
  /** Ends the heartbeat and removes the lock (only when it is still ours). */
  release: () => Promise<void>
}

export interface LockOptions {
  /** How long the lease lasts without a heartbeat, default 60 seconds. */
  leaseMs?: number
  /** How often the lease is renewed, default a third of the lease. */
  heartbeatMs?: number
}

export const DefaultLeaseMs = 60_000

export function locksCollectionOf(database: MongocampDatabase): Collection<LockDocument> {
  return database.db().collection<LockDocument>(database.internalCollectionName(LocksCollection))
}

function isDuplicateKey(error: unknown): boolean {
  return error instanceof MongoServerError && Number(error.code) === 11000
}

/** Takes the lock when it is free or its lease ran out; undefined when another instance holds it. */
export async function tryLock(database: MongocampDatabase, name: string, options: LockOptions = {}): Promise<HeldLock | undefined> {
  const leaseMs = options.leaseMs ?? DefaultLeaseMs
  const owner = randomBytes(8).toString('hex')
  const locks = locksCollectionOf(database)
  const now = new Date()
  try {
    await locks.updateOne(
      { _id: name, expiresAt: { $lt: now } },
      { $set: { owner, acquiredAt: now, expiresAt: new Date(now.getTime() + leaseMs) } },
      { upsert: true },
    )
  }
  catch (error) {
    // the document exists with a lease that has not run out: the upsert collides with it
    if (isDuplicateKey(error)) {
      return undefined
    }
    throw error
  }
  const heartbeat = setInterval(() => {
    locks.updateOne({ _id: name, owner }, { $set: { expiresAt: new Date(Date.now() + leaseMs) } }).catch(() => undefined)
  }, options.heartbeatMs ?? Math.max(1000, Math.floor(leaseMs / 3)))
  heartbeat.unref?.()
  return {
    name,
    owner,
    release: async () => {
      clearInterval(heartbeat)
      await locks.deleteOne({ _id: name, owner })
    },
  }
}

/** Runs `body` while holding the lock; undefined (and `body` not run) when another instance holds it. */
export async function withLock<T>(database: MongocampDatabase, name: string, body: () => Promise<T>, options: LockOptions = {}): Promise<{ result: T } | undefined> {
  const lock = await tryLock(database, name, options)
  if (lock === undefined) {
    return undefined
  }
  try {
    return { result: await body() }
  }
  finally {
    await lock.release()
  }
}
