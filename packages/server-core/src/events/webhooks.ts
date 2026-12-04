import { createHmac, randomBytes } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns'
import type { LookupAddress } from 'node:dns'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import type { Collection, Document } from 'mongodb'
import { ObjectId } from 'mongodb'
import { documentToJson } from '../bson/response'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { DraftPaths } from '../collections/drafts'
import { collectionOf } from '../collections/names'
import { stripDocument } from '../collections/protect'
import { secretFieldsOf, withoutSecrets } from '../documents/secrets'
import type { MongocampFeature } from '../features'
import type { EventName } from './bus'

/**
 * Outbound webhooks (3.0.0, plan 12 phase 30): an HTTP POST to a URL for the document events of collections.
 *
 * - Stored in `<AUTH_PREFIX>webhooks` through the admin routes (`/system/webhooks`), or declared in code with
 *   `server.use(webhooks([{ id, url, events, collections, secret }]))`.
 * - Every event becomes a job of the queue (`mongocamp.webhook`): a receiver that is down is retried with backoff.
 * - The body is `{ id, event, collection, documentIds, at, documents? }` (`documents` with `includeDocuments`: the current documents
 *   without secret fields, fields with read rules and draft working copies). The header `x-mongocamp-signature: t=<unix>,v1=<hex>` is
 *   the HMAC-SHA256 of `<t>.<body>` with the secret of the webhook.
 * - SSRF guard: http(s) only, no redirects followed, and the connection is made through a DNS lookup that refuses private, loopback,
 *   link-local and other internal addresses (`WEBHOOKS_ALLOW_PRIVATE` allows them, e.g. in development). The check is the lookup of the
 *   connection itself, so a DNS answer that changes in between cannot get around it.
 * - A delivery log (`<AUTH_PREFIX>webhook_deliveries`, 7 days); after `WEBHOOKS_DISABLE_AFTER` failed deliveries in a row a stored
 *   webhook is switched off.
 */

export const WebhooksCollection = 'webhooks'
export const WebhookDeliveriesCollection = 'webhook_deliveries'
export const WebhookJob = 'mongocamp.webhook'
export const SignatureHeader = 'x-mongocamp-signature'

export const WebhookEvents = ['document:create', 'document:update', 'document:delete', 'document:restore'] as const
export type WebhookEvent = (typeof WebhookEvents)[number]

export interface WebhookDefinition {
  id: string
  url: string
  /** The events, or `['*']` for all document events. */
  events: Array<WebhookEvent | '*'>
  /** The collections (as in the paths, `orders` or `otherdb:orders`); all when absent. */
  collections?: string[]
  secret: string
  active: boolean
  /** Send the current documents along (default false: ids only). */
  includeDocuments?: boolean
}

export interface WebhookDocument extends Omit<WebhookDefinition, 'id'> {
  _id: string
  createdAt: Date
  updatedAt: Date
  /** Failed deliveries in a row. */
  failures: number
  disabledAt?: Date
}

export interface WebhookDelivery {
  _id: ObjectId
  webhookId: string
  event: string
  collection: string
  jobId: string
  attempt: number
  ok: boolean
  /** The status of the answer; 0 without one (connection, refused address, timeout). */
  status: number
  error?: string
  durationMs: number
  at: Date
}

export interface WebhookJobPayload {
  webhookId: string
  event: WebhookEvent
  collection: string
  documentIds: unknown[]
  at: string
}

// ----- addresses -----

const internal = new BlockList()
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) {
  internal.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) {
  internal.addSubnet(network, prefix, 'ipv6')
}

/** Whether an address is internal (private, loopback, link-local, multicast, ...), also an IPv4 address mapped into IPv6. */
export function isInternalAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
  if (mapped !== null) {
    return internal.check(mapped[1]!, 'ipv4')
  }
  const family = isIP(address)
  return family === 0 ? true : internal.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

/** A URL a webhook may call: http or https, no credentials in it; 400-style errors as `TypeError`. */
export function checkWebhookUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    throw new TypeError(`not a URL: ${value}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TypeError('a webhook URL must be http or https')
  }
  if (url.username !== '' || url.password !== '') {
    throw new TypeError('a webhook URL must not contain credentials')
  }
  return url
}

export function signature(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
}

/** Checks a signature header (for receivers and the tests): `t=<unix>,v1=<hex>` within `toleranceSeconds`. */
export function verifySignature(secret: string, header: string, body: string, toleranceSeconds = 300, now = Date.now()): boolean {
  const parts = Object.fromEntries(header.split(',').map(part => part.trim().split('=') as [string, string]))
  const timestamp = Number(parts['t'])
  const v1 = parts['v1']
  if (!Number.isInteger(timestamp) || Math.abs(now / 1000 - timestamp) > toleranceSeconds || typeof v1 !== 'string') {
    return false
  }
  const expected = Buffer.from(signature(secret, timestamp, body), 'hex')
  const given = Buffer.from(v1, 'hex')
  return expected.length === given.length && expected.equals(given)
}

interface PostResult { status: number, error?: string }

/** A POST through a lookup that refuses internal addresses (unless allowed); no redirect is followed. */
function post(url: URL, body: string, headers: Record<string, string>, options: { allowPrivate: boolean, timeoutMs: number }): Promise<PostResult> {
  const lookup = (hostname: string, lookupOptions: object, callback: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) => {
    dnsLookup(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
      if (error !== null) {
        callback(error, [])
        return
      }
      const list = addresses as LookupAddress[]
      const refused = list.find(entry => isInternalAddress(entry.address))
      if (!options.allowPrivate && refused !== undefined) {
        callback(Object.assign(new Error(`the address ${refused.address} of ${hostname} is internal (WEBHOOKS_ALLOW_PRIVATE)`), { code: 'EWEBHOOKADDRESS' }), [])
        return
      }
      const all = (lookupOptions as { all?: boolean }).all === true
      if (all) {
        callback(null, list)
      }
      else {
        callback(null, list[0]!.address, list[0]!.family)
      }
    })
  }
  // a literal address does not go through the lookup
  const literal = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(literal) !== 0 && !options.allowPrivate && isInternalAddress(literal)) {
    return Promise.resolve({ status: 0, error: `the address ${literal} is internal (WEBHOOKS_ALLOW_PRIVATE)` })
  }
  return new Promise((resolve) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const request = send(url, { method: 'POST', headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) }, lookup, timeout: options.timeoutMs }, (response) => {
      response.resume()
      response.on('end', () => resolve({ status: response.statusCode ?? 0 }))
      response.on('error', error => resolve({ status: response.statusCode ?? 0, error: error.message }))
    })
    request.on('timeout', () => request.destroy(new Error(`no answer within ${options.timeoutMs} ms`)))
    request.on('error', error => resolve({ status: 0, error: error.message }))
    request.end(body)
  })
}

// ----- the webhooks of a server -----

export function webhookJson(webhook: WebhookDocument, withSecret = false): Record<string, unknown> {
  return {
    id: webhook._id,
    url: webhook.url,
    events: webhook.events,
    ...(webhook.collections !== undefined ? { collections: webhook.collections } : {}),
    active: webhook.active,
    includeDocuments: webhook.includeDocuments === true,
    failures: webhook.failures,
    ...(webhook.disabledAt !== undefined ? { disabledAt: webhook.disabledAt.toISOString() } : {}),
    createdAt: webhook.createdAt.toISOString(),
    ...(withSecret ? { secret: webhook.secret } : {}),
  }
}

export class Webhooks {
  private stored: WebhookDocument[] = []
  private readonly declared = new Map<string, WebhookDocument>()
  private loaded: Promise<void> | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly stops: Array<() => void> = []

  constructor(private readonly context: MongocampContext) {}

  get collection(): Collection<WebhookDocument> {
    return this.context.database.db().collection<WebhookDocument>(this.context.database.internalCollectionName(WebhooksCollection))
  }

  get deliveries(): Collection<WebhookDelivery> {
    return this.context.database.db().collection<WebhookDelivery>(this.context.database.internalCollectionName(WebhookDeliveriesCollection))
  }

  /** The listeners of the document events (scoped to the collections of the webhooks), the queue handler, the refresh of the stored ones. */
  async start(): Promise<void> {
    await this.deliveries.createIndex({ at: 1 }, { expireAfterSeconds: 7 * 86_400 })
    await this.deliveries.createIndex({ webhookId: 1, at: -1 })
    await this.reload()
    for (const event of WebhookEvents) {
      this.stops.push(this.context.events.on(event as EventName, (payload) => {
        void this.dispatch(event, payload as unknown as Record<string, unknown>).catch(error => this.context.logger.error('[mongocamp] a webhook could not be queued', error))
      }, { collections: collection => this.wanted(event, collection) }))
    }
    this.ensureHandler()
    // the other instances change the stored webhooks too
    this.timer = setInterval(() => void this.reload().catch(() => undefined), 30_000)
    this.timer.unref?.()
  }

  stop(): void {
    clearInterval(this.timer)
    this.stops.splice(0).forEach(stop => stop())
    this.handling = false
  }

  /** The queue handler only once there is a webhook: an instance without webhooks does not poll the queue for them. */
  private handling = false
  private ensureHandler(): void {
    if (!this.handling && this.all().length > 0) {
      this.handling = true
      this.stops.push(this.context.queue.handle<WebhookJobPayload>(WebhookJob, job => this.deliver(job.id, job.payload, job.attempt)))
    }
  }

  reload(): Promise<void> {
    this.loaded = (async () => {
      this.stored = await this.collection.find({}).toArray()
      this.ensureHandler()
    })()
    return this.loaded
  }

  declare(definitions: WebhookDefinition[]): () => void {
    const now = new Date()
    for (const definition of definitions) {
      checkWebhookUrl(definition.url)
      if (this.declared.has(definition.id)) {
        throw new Error(`the webhook ${definition.id} is declared twice`)
      }
      const { id, ...rest } = definition
      this.declared.set(id, { ...rest, _id: id, createdAt: now, updatedAt: now, failures: 0 })
    }
    this.ensureHandler()
    return () => definitions.forEach(definition => this.declared.delete(definition.id))
  }

  isDeclared(id: string): boolean {
    return this.declared.has(id)
  }

  all(): WebhookDocument[] {
    return [...this.declared.values(), ...this.stored]
  }

  private find(id: string): WebhookDocument | undefined {
    return this.all().find(webhook => webhook._id === id)
  }

  private matches(webhook: WebhookDocument, event: WebhookEvent, collection: string): boolean {
    return webhook.active
      && (webhook.events.includes('*') || webhook.events.includes(event))
      && (webhook.collections === undefined || webhook.collections.length === 0 || webhook.collections.includes(collection))
  }

  private wanted(event: WebhookEvent, collection: string): boolean {
    return this.all().some(webhook => this.matches(webhook, event, collection))
  }

  /** One job per matching webhook and event. */
  private async dispatch(event: WebhookEvent, payload: Record<string, unknown>): Promise<void> {
    const collection = String(payload['collectionName'])
    const hooks = this.all().filter(webhook => this.matches(webhook, event, collection))
    if (hooks.length === 0) {
      return
    }
    const ids = documentIdsOf(event, payload)
    if (ids.length === 0) {
      return
    }
    const at = new Date().toISOString()
    for (const webhook of hooks) {
      await this.context.queue.enqueue(WebhookJob, { webhookId: webhook._id, event, collection, documentIds: ids, at } satisfies WebhookJobPayload, { retries: 5, backoff: { type: 'exponential', delayMs: 2000 } })
    }
  }

  /** The current documents of the ids without secrets, fields with read rules and draft working copies (`includeDocuments`). */
  private async documentsOf(collection: string, ids: unknown[]): Promise<Document[]> {
    const declared = this.context.collections.resolve(this.context, collection)
    const ruled = (declared?.fieldRules ?? []).filter(rule => rule.read !== undefined).map(rule => rule.path)
    const hidden = [...ruled, ...(declared?.behaviours.drafts !== undefined ? DraftPaths : [])]
    const secrets = secretFieldsOf(this.context.database, collection)
    const stored = await collectionOf(this.context.database, collection).find({ _id: { $in: ids } } as Document).toArray()
    return stored.map(document => documentToJson(withoutSecrets(hidden.length > 0 ? stripDocument(document, hidden) as Document : document, secrets), 'relaxed'))
  }

  /** Delivers one job; a failed delivery throws, so the queue retries it. */
  async deliver(jobId: string, job: WebhookJobPayload, attempt: number): Promise<void> {
    await this.loaded
    const webhook = this.find(job.webhookId)
    if (webhook === undefined || !webhook.active) {
      return
    }
    const body = JSON.stringify({
      id: jobId,
      event: job.event,
      collection: job.collection,
      documentIds: job.documentIds.map(id => documentToJson({ id }, 'relaxed')['id']),
      at: job.at,
      ...(webhook.includeDocuments === true ? { documents: await this.documentsOf(job.collection, job.documentIds.map(reviveId)) } : {}),
    })
    const timestamp = Math.floor(Date.now() / 1000)
    const started = Date.now()
    let result: PostResult
    try {
      result = await post(checkWebhookUrl(webhook.url), body, {
        'content-type': 'application/json',
        'user-agent': 'mongocamp-webhooks',
        'x-mongocamp-event': job.event,
        'x-mongocamp-delivery': jobId,
        [SignatureHeader]: `t=${timestamp},v1=${signature(webhook.secret, timestamp, body)}`,
      }, { allowPrivate: this.context.config.boolean(ConfigKeys.WebhooksAllowPrivate), timeoutMs: this.context.config.number(ConfigKeys.WebhooksTimeout) })
    }
    catch (error) {
      result = { status: 0, error: error instanceof Error ? error.message : String(error) }
    }
    const ok = result.status >= 200 && result.status < 300
    await this.deliveries.insertOne({
      _id: new ObjectId(),
      webhookId: webhook._id,
      event: job.event,
      collection: job.collection,
      jobId,
      attempt,
      ok,
      status: result.status,
      ...(result.error !== undefined ? { error: result.error.slice(0, 500) } : {}),
      durationMs: Date.now() - started,
      at: new Date(),
    })
    if (ok) {
      if (webhook.failures > 0 && !this.declared.has(webhook._id)) {
        await this.collection.updateOne({ _id: webhook._id }, { $set: { failures: 0 } })
        webhook.failures = 0
      }
      return
    }
    webhook.failures += 1
    if (!this.declared.has(webhook._id)) {
      const disableAfter = this.context.config.number(ConfigKeys.WebhooksDisableAfter)
      const updated = await this.collection.findOneAndUpdate({ _id: webhook._id }, { $inc: { failures: 1 } }, { returnDocument: 'after' })
      if (updated !== null && disableAfter > 0 && updated.failures >= disableAfter) {
        await this.collection.updateOne({ _id: webhook._id }, { $set: { active: false, disabledAt: new Date() } })
        webhook.active = false
        this.context.logger.warn(`[mongocamp] the webhook ${webhook._id} (${webhook.url}) was switched off after ${updated.failures} failed deliveries`)
        return
      }
    }
    throw new Error(`the webhook ${webhook._id} answered ${result.status}${result.error !== undefined ? `: ${result.error}` : ''}`)
  }

  // ----- administration -----

  async create(input: Omit<WebhookDefinition, 'id' | 'secret' | 'active'> & { active?: boolean | undefined, secret?: string | undefined }): Promise<WebhookDocument> {
    checkWebhookUrl(input.url)
    const now = new Date()
    const webhook: WebhookDocument = {
      _id: randomBytes(8).toString('hex'),
      url: input.url,
      events: input.events,
      ...(input.collections !== undefined ? { collections: input.collections } : {}),
      secret: input.secret ?? randomBytes(32).toString('base64url'),
      active: input.active ?? true,
      ...(input.includeDocuments !== undefined ? { includeDocuments: input.includeDocuments } : {}),
      createdAt: now,
      updatedAt: now,
      failures: 0,
    }
    await this.collection.insertOne(webhook)
    await this.reload()
    return webhook
  }

  async update(id: string, changes: Partial<Pick<WebhookDocument, 'url' | 'events' | 'collections' | 'active' | 'includeDocuments'>>): Promise<WebhookDocument | undefined> {
    if (changes.url !== undefined) {
      checkWebhookUrl(changes.url)
    }
    // switched on again: the failures start over
    const reset = changes.active === true ? { failures: 0 } : {}
    const updated = await this.collection.findOneAndUpdate({ _id: id }, { $set: { ...changes, ...reset, updatedAt: new Date() }, ...(changes.active === true ? { $unset: { disabledAt: '' } } : {}) }, { returnDocument: 'after' })
    await this.reload()
    return updated ?? undefined
  }

  async remove(id: string): Promise<boolean> {
    const result = await this.collection.deleteOne({ _id: id })
    await this.reload()
    return result.deletedCount === 1
  }

  async get(id: string): Promise<WebhookDocument | undefined> {
    return (await this.collection.findOne({ _id: id })) ?? undefined
  }

  async deliveriesOf(id: string, limit: number): Promise<WebhookDelivery[]> {
    return this.deliveries.find({ webhookId: id }).sort({ at: -1 }).limit(limit).toArray()
  }
}

/** The ids of the documents of an event: inserted ids, else the `_id` of the old values (update, delete, restore). */
function documentIdsOf(event: WebhookEvent, payload: Record<string, unknown>): unknown[] {
  if (event === 'document:create') {
    const response = payload['insertResponse'] as { insertedIds?: unknown[] } | undefined
    const documents = payload['documents'] as Document[] | undefined
    return documents !== undefined ? documents.map(document => document['_id']) : (response?.insertedIds ?? [])
  }
  const old = (payload['oldValues'] as Document[] | undefined) ?? []
  return old.map(document => document['_id']).filter(id => id !== undefined)
}

/** An id of a job payload (stored in the queue as it was) back as `ObjectId` where it was one. */
function reviveId(id: unknown): unknown {
  return typeof id === 'string' && ObjectId.isValid(id) && id.length === 24 ? new ObjectId(id) : id
}

/** Declared webhooks (3.0.0): `server.use(webhooks([{ id, url, events, collections, secret, active: true }]))`. */
export function webhooks(definitions: WebhookDefinition[]): MongocampFeature {
  return {
    name: `webhooks(${definitions.map(definition => definition.id).sort().join(',')})`,
    setup: context => context.webhooks.declare(definitions),
  }
}
