import { randomBytes } from 'node:crypto'
import type { Db } from 'mongodb'
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import type { ExtraServer } from './setup/target'
import { bearer, isInProcess, loginToken, startExtraServer } from './setup/target'

// 2.3.0 (plan 04 phase 11): live updates as Server-Sent Events on change streams, scoped like every read. Needs a replica set:
// MONGO_RS_URL (e.g. mongodb://127.0.0.1:27018/?replicaSet=rs0); without one only the 501 of a standalone server is checked.

const replicaSetUrl = process.env.MONGO_RS_URL

interface LiveEvent { id?: string, event: string, data: Record<string, unknown> }

/** Reads the events of an SSE response until `count` arrived (or the time is up). */
function reader(response: Response) {
  const events: LiveEvent[] = []
  const decoder = new TextDecoder()
  const body = response.body!.getReader()
  let buffer = ''
  let done = false
  const pump = (async () => {
    while (!done) {
      const { value, done: end } = await body.read()
      if (end) {
        break
      }
      buffer += decoder.decode(value, { stream: true })
      let index = buffer.indexOf('\n\n')
      while (index >= 0) {
        const block = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const fields = Object.fromEntries(block.split('\n').filter(line => !line.startsWith(':') && line.includes(':')).map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]))
        if (fields.event !== undefined) {
          events.push({ id: fields.id, event: fields.event, data: JSON.parse(fields.data ?? '{}') })
        }
        index = buffer.indexOf('\n\n')
      }
    }
  })().catch(() => undefined)
  return {
    events,
    async until(count: number): Promise<LiveEvent[]> {
      for (let attempt = 0; attempt < 100 && events.length < count; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 30))
      }
      return events
    },
    async stop() {
      done = true
      await body.cancel().catch(() => undefined)
      await pump
    },
  }
}

const users = [
  { userId: 'watch_admin', password: 'watch-admin-password', roles: ['watchAdmin'] },
  { userId: 'watch_alice', password: 'watch-alice-password', roles: ['watchUser'] },
  { userId: 'watch_bob', password: 'watch-bob-password', roles: ['watchUser'] },
]
const roles = [
  { name: 'watchAdmin', isAdmin: true, collectionGrants: [] },
  { name: 'watchUser', isAdmin: false, collectionGrants: [{ name: '*', read: true, write: true, administrate: false, grantType: 'COLLECTION' }] },
]
const staticAuth = { AUTH_HANDLER: 'static', AUTH_USERS: JSON.stringify(users), AUTH_ROLES: JSON.stringify(roles) }

describe.runIf(isInProcess() && replicaSetUrl !== undefined)('live updates (replica set)', () => {
  const suffix = randomBytes(3).toString('hex')
  const orders = `live_orders_${suffix}`
  const notes = `live_notes_${suffix}`
  const links = `live_links_${suffix}`
  let server: ExtraServer
  let client: MongoClient
  let db: Db
  const tokens: Record<string, string> = {}

  const watch = (who: string, collection: string, query = '', headers: Record<string, string> = {}) =>
    fetch(`${server.baseUrl}/mongodb/collections/${collection}/documents/watch${query}`, { headers: { ...bearer(tokens[who]!), ...headers } })
  const call = (who: string, method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(tokens[who]!), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  beforeAll(async () => {
    server = await startExtraServer(staticAuth, { featureSwitches: false, connectionUri: replicaSetUrl })
    await server.core.use(collections([
      defineMongocampCollection({ name: orders, schema: z.looseObject({ status: z.string() }), softDelete: true }),
      defineMongocampCollection({ name: notes, schema: z.looseObject({ text: z.string() }), owner: true }),
      defineMongocampCollection({ name: links, schema: z.looseObject({ noteId: z.instanceof(ObjectId) }), refs: { noteId: notes } }),
    ]))
    for (const user of users) {
      tokens[user.userId] = await loginToken({ user: user.userId, password: user.password }, server.baseUrl)
    }
    client = new MongoClient(replicaSetUrl!)
    await client.connect()
    db = client.db(server.core.context.database.db().databaseName)
  })

  afterAll(async () => {
    await db?.dropDatabase().catch(() => undefined)
    await client?.close()
    await server?.close()
  })

  it('streams upsert and remove, also for documents that enter or leave the filter, soft deletes and restores', async () => {
    const response = await watch('watch_admin', orders, `?filter=${encodeURIComponent('status:open')}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const live = reader(response)
    try {
      const id = new ObjectId()
      const hex = id.toHexString()
      await new Promise(resolve => setTimeout(resolve, 200))
      // one change after the other, as a user would see them: each event shows the document as it is
      const steps: Array<[() => Promise<unknown>, string, string, number | undefined]> = [
        [() => db.collection(orders).insertOne({ _id: id, status: 'open', n: 1 }), 'upsert', 'it', 1],
        // 3.0.0 (security review L2): a new document outside the filter or scope sends nothing (it was never in the list)
        [async () => {
          await db.collection(orders).insertOne({ status: 'done' })
          await db.collection(orders).updateOne({ _id: id }, { $set: { seen: true } })
        }, 'upsert', 'it', 1],
        [() => db.collection(orders).updateOne({ _id: id }, { $set: { n: 2 } }), 'upsert', 'it', 2],
        [() => db.collection(orders).updateOne({ _id: id }, { $set: { status: 'done' } }), 'remove', 'it', undefined], // left the filter
        [() => db.collection(orders).updateOne({ _id: id }, { $set: { status: 'open' } }), 'upsert', 'it', 2], // back in it
        [() => call('watch_admin', 'DELETE', `/mongodb/collections/${orders}/documents/${hex}`), 'remove', 'it', undefined], // soft deleted
        [() => call('watch_admin', 'POST', `/mongodb/collections/${orders}/documents/${hex}/restore`), 'upsert', 'it', 2], // restored
        [() => db.collection(orders).deleteOne({ _id: id }), 'remove', 'it', undefined], // deleted
      ]
      for (const [index, [write, kind, which, n]] of steps.entries()) {
        await write()
        const events = await live.until(index + 1)
        const event = events[index]!
        expect([event.event, (event.data.id as { $oid?: string })?.$oid === hex ? 'it' : 'other', (event.data.document as { n?: number } | undefined)?.n]).toEqual([kind, which, n])
      }
      const events = live.events
      expect(events.every(event => typeof event.id === 'string' && event.id.length > 0)).toBe(true)
    }
    finally {
      await live.stop()
    }
  })

  it('resumes after the last event the client saw (Last-Event-ID)', async () => {
    const first = reader(await watch('watch_admin', orders))
    await new Promise(resolve => setTimeout(resolve, 200))
    await db.collection(orders).insertOne({ status: 'open', step: 1 })
    const [seen] = await first.until(1)
    await first.stop()
    // changes while the client is away
    await db.collection(orders).insertOne({ status: 'open', step: 2 })
    await db.collection(orders).insertOne({ status: 'open', step: 3 })
    const resumed = reader(await watch('watch_admin', orders, '', { 'last-event-id': seen!.id! }))
    try {
      const events = await resumed.until(2)
      expect(events.map(event => (event.data.document as { step: number }).step)).toEqual([2, 3])
    }
    finally {
      await resumed.stop()
    }
  })

  it('starts now with reset for a Last-Event-ID that is no resume token, or one the database refuses (2.5.0; before: 500)', async () => {
    for (const lastEventId of ['not-a-token', '00ff00ff00']) {
      const response = await watch('watch_admin', orders, '', { 'last-event-id': lastEventId })
      expect(response.status, lastEventId).toBe(200)
      const live = reader(response)
      try {
        await new Promise(resolve => setTimeout(resolve, 300))
        await db.collection(orders).insertOne({ status: 'open', step: 'after-reset' })
        const events = await live.until(2)
        expect(events[0]?.event, lastEventId).toBe('reset')
        expect(events.some(event => event.event === 'upsert' && (event.data.document as { step?: string }).step === 'after-reset'), lastEventId).toBe(true)
      }
      finally {
        await live.stop()
      }
    }
  })

  it('server.close() ends the open streams before the database is closed (2.5.0)', async () => {
    const extra = await startExtraServer(staticAuth, { featureSwitches: false, connectionUri: replicaSetUrl })
    const token = await loginToken({ user: 'watch_admin', password: 'watch-admin-password' }, extra.baseUrl)
    const open = await Promise.all([orders, notes].map(name => fetch(`${extra.baseUrl}/mongodb/collections/${name}/documents/watch`, { headers: bearer(token) })))
    expect(open.map(response => response.status)).toEqual([200, 200])
    const bodies = open.map(response => response.text())
    await new Promise(resolve => setTimeout(resolve, 200))
    // the core alone (the HTTP server stays up): its close() must end the streams itself, cleanly
    await extra.core.close()
    const ended = await Promise.race([Promise.all(bodies).then(() => 'ended', () => 'broken'), new Promise(resolve => setTimeout(() => resolve('open'), 5000))])
    expect(ended).toBe('ended')
    await extra.close().catch(() => undefined)
  })

  it('applies the owner scope: a user gets no events of the documents of another', async () => {
    const bobs = reader(await watch('watch_bob', notes))
    try {
      await new Promise(resolve => setTimeout(resolve, 200))
      await call('watch_alice', 'PUT', `/mongodb/collections/${notes}/documents`, { text: 'alice' })
      await call('watch_bob', 'PUT', `/mongodb/collections/${notes}/documents`, { text: 'bob' })
      // 3.0.0 (security review L2): alice's new note sends bob nothing (before: a remove with its id)
      const events = await bobs.until(1)
      expect(events.map(event => [event.event, (event.data.document as { text?: string } | undefined)?.text])).toEqual([['upsert', 'bob']])
    }
    finally {
      await bobs.stop()
    }
  })

  it('expands the references of each upsert with the scope of the target (2.4.0)', async () => {
    expect((await watch('watch_bob', links, '?expand=text')).status).toBe(400)
    const noteOf = async (who: string, text: string) => new ObjectId(((await (await call(who, 'PUT', `/mongodb/collections/${notes}/documents`, { text })).json()) as { insertedIds: string[] }).insertedIds[0])
    const alices = await noteOf('watch_alice', 'alice note')
    const bobsNote = await noteOf('watch_bob', 'bob note')
    const bobs = reader(await watch('watch_bob', links, '?expand=noteId'))
    try {
      await new Promise(resolve => setTimeout(resolve, 200))
      await db.collection(links).insertMany([{ name: 'to alice', noteId: alices }, { name: 'to bob', noteId: bobsNote }])
      const events = await bobs.until(2)
      expect(events.map(event => [event.event, (event.data.document as { name: string }).name, (event.data.document as { noteId: { text?: string } | null }).noteId?.text ?? null]))
        .toEqual([['upsert', 'to alice', null], ['upsert', 'to bob', 'bob note']])
    }
    finally {
      await bobs.stop()
    }
  })

  it('follows the references with followRefs (2.10.0): a changed note updates the links to it, many send refresh', async () => {
    const note = new ObjectId(((await (await call('watch_alice', 'PUT', `/mongodb/collections/${notes}/documents`, { text: 'before' })).json()) as { insertedIds: string[] }).insertedIds[0])
    await db.collection(links).insertOne({ name: 'follower', noteId: note })
    const plain = reader(await watch('watch_alice', links, '?expand=noteId'))
    const following = reader(await watch('watch_alice', links, '?expand=noteId&followRefs=true'))
    try {
      await new Promise(resolve => setTimeout(resolve, 300))
      await db.collection(notes).updateOne({ _id: note }, { $set: { text: 'after' } })
      const events = await following.until(1)
      expect(events.map(event => [event.event, (event.data.document as { name: string }).name, (event.data.document as { noteId: { text: string } }).noteId.text]))
        .toEqual([['upsert', 'follower', 'after']])
      expect(events[0]!.id).toBeUndefined()
      // without followRefs nothing is sent for the change of the note
      expect(plain.events).toEqual([])
      await db.collection(links).insertMany(Array.from({ length: 101 }, (_, index) => ({ name: `many-${index}`, noteId: note })))
      await following.until(102)
      const before = following.events.length
      await db.collection(notes).updateOne({ _id: note }, { $set: { text: 'again' } })
      const after = await following.until(before + 1)
      expect(after.at(-1)!.event).toBe('refresh')
    }
    finally {
      await plain.stop()
      await following.stop()
    }
  })

  it('refuses collections of the server and users without the read grant', async () => {
    expect((await watch('watch_admin', 'mc_users')).status).toBe(400)
    const outsider = await fetch(`${server.baseUrl}/mongodb/collections/${orders}/documents/watch`)
    expect(outsider.status).toBe(401)
  })
})

describe.runIf(isInProcess())('live updates (standalone server)', () => {
  it('answers 501 with the hint to poll without a replica set', async () => {
    const server = await startExtraServer(staticAuth, { featureSwitches: false })
    try {
      const token = await loginToken({ user: 'watch_admin', password: 'watch-admin-password' }, server.baseUrl)
      const response = await fetch(`${server.baseUrl}/mongodb/collections/anything/documents/watch`, { headers: bearer(token) })
      expect(response.status).toBe(501)
      expect(response.headers.get('x-error-code')).toBe('5011')
    }
    finally {
      await server.close()
    }
  })
})
