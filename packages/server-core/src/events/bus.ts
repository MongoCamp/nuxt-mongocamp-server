import { randomUUID } from 'node:crypto'
import { createHooks } from 'hookable'
import type { Schemas } from '../api-types'
import type { UserInformation } from '../auth/model'
import type { DraftAction } from './interceptors'
import type { QueuedJob } from '../jobs/queue'

/**
 * The events of the server (`event/*.scala`, `EventSystem.scala`) on a `hookable` bus, the hook system of Nitro and Nuxt. An event is only a
 * notification: a failing listener is logged and never turns a request that already changed data into an error response. The Scala server
 * sent the events to the members of its JGroups cluster; here every instance has its own bus.
 */

export interface EventBase {
  id: string
  eventDate: Date
  /** The name of the hook, e.g. `document:create`. */
  name: string
}

/** `actedBy` (2.7.0): the administrator who sent the request when it acted for `user` (header `X-AUTH-ACT-AS`). */
/** A mail of the auth flows (3.0.0). */
export interface AuthMail {
  kind: 'verify' | 'reset' | 'invite' | 'magic'
  /** The address to send to. */
  to: string
  /** The link of the application with the token (`AUTH_APP_URL` + `/verify-email`, `/reset-password`, `/register`, `/login-link`). */
  url: string
  token: string
  /** The 6-digit code of a magic link (phase 25). */
  code?: string
  expiresAt: Date
  /** The user the mail is for (absent for an invitation). */
  user?: { userId: string, displayName?: string }
}

type ByUser<T = object> = { user: UserInformation, actedBy?: UserInformation } & T
type Document = Record<string, unknown>

/** The fields of `HttpRequestStartEvent` / `HttpRequestCompletedEvent`. */
export interface HttpRequestFields {
  requestId: string
  httpMethod: string
  /** The operationId of the OpenAPI spec, the tag when there is none. */
  methodName: string
  uri: string
  remoteAddress: string
  /** The user of the credentials (`INVALID_TOKEN`, `INVALID_AUTH`, `INVALID_APIKEY` for credentials that are not valid, empty without); only resolved when a listener waits for it. */
  userId: string
  controller: string
  controllerMethod: string
  comment: string
  /** The trace of the request (2.11.0, with tracing). */
  traceId?: string
}

export interface MongocampEvents {
  'server:started': object
  'http:requestStart': HttpRequestFields
  'http:requestCompleted': HttpRequestFields & { durationMillis: number, responseCode: number }
  'config:update': { key: string, newValue: unknown, oldValue: unknown, callingMethod: string }

  'user:login': ByUser
  /**
   * 3.0.0: a mail of the auth flows to send (verification, password reset, invitation, magic link): the core sends no mail itself, a
   * listener does (Nitro hook `mongocamp:auth:mail`, or `server.events.on('auth:mail', ...)`).
   */
  'auth:mail': AuthMail
  /** 3.1.0: a job of the queue finished, or failed for the last time (dead letter). */
  'queue:done': { job: QueuedJob }
  'queue:failed': { job: QueuedJob }
  'user:logout': ByUser
  'user:create': ByUser<{ createdUser: UserInformation }>
  'user:delete': ByUser<{ deletedUser: string }>
  'user:updatePassword': ByUser<{ changedUserId: string }>
  'user:updateApiKey': ByUser<{ changedUserId: string }>
  'user:updateRoles': ByUser<{ changedUserId: string, userRoles: string[] }>
  /** 3.0.0: the profile fields of a user changed (the names of the fields). */
  'user:update': ByUser<{ changedUserId: string, fields: string[] }>
  'role:create': ByUser<{ role: unknown }>
  'role:update': ByUser<{ role: string, updateRoleRequest: unknown }>
  'role:delete': ByUser<{ deletedRole: string }>

  'database:drop': ByUser<{ databaseName: string }>
  'collection:create': ByUser<{ collectionName: string }>
  'collection:drop': ByUser<{ collectionName: string }>
  'collection:clear': ByUser<{ collectionName: string }>
  'collection:modify': ByUser<{ collectionName: string }>
  'collection:rename': ByUser<{ collectionName: string, newCollectionName: string }>
  'collection:copy': ByUser<{ collectionName: string, newCollectionName: string }>

  /** `documents` (2.3.0): the inserted documents of an insert or insertMany (not of an import), read only by listeners that need them. */
  /** `restoredFrom` (2.11.0): the document was put back from this audit record (`restoreVersion`). */
  'document:create': ByUser<{ collectionName: string, insertResponse: Schemas['InsertResponse'], documents?: Document[], restoredFrom?: unknown }>
  /** `oldValues` are read only when a listener is registered for the hook. */
  /** `source` (2.3.0): a replace, a partial update or an update of many documents. */
  /**
   * `restoredFrom` (2.11.0): the document was put back to the state of this audit record; `draft` (2.11.0): a publish, unpublish or
   * discard of the drafts of the document.
   */
  'document:update': ByUser<{ collectionName: string, updateResponse: Schemas['UpdateResponse'], oldValues: Document[], source?: 'replace' | 'update' | 'updateMany', restoredFrom?: unknown, draft?: DraftAction }>
  /** `softDeleted` (2.3.0): a before-hook turned the delete into an update (`instead`), the documents are still stored. */
  'document:delete': ByUser<{ collectionName: string, deleteResponse: Schemas['DeleteResponse'], oldValues: Document[], softDeleted?: boolean }>
  /** A soft-deleted document was restored (2.3.0); `oldValues` as for updates. */
  'document:restore': ByUser<{ collectionName: string, updateResponse: Schemas['UpdateResponse'], oldValues: Document[] }>

  'bucket:drop': ByUser<{ bucketName: string }>
  'bucket:clear': ByUser<{ bucketName: string }>
  'file:create': ByUser<{ bucketName: string, insertResponse: Schemas['InsertResponse'] }>
  'file:update': ByUser<{ bucketName: string, updateResponse: Schemas['UpdateResponse'] }>
  'file:delete': ByUser<{ bucketName: string, deleteResponse: Schemas['DeleteResponse'] }>

  'job:create': ByUser<{ jobConfig: Schemas['JobConfig'] }>
  'job:update': ByUser<{ jobName: string, jobGroup: string, jobConfig: Schemas['JobConfig'] }>
  'job:delete': ByUser<{ jobName: string, jobGroup: string }>
  /** A run of a job ended, with the error of a failed run. */
  'job:executed': { jobName: string, jobGroup: string, className: string, durationMillis: number, error?: unknown }
}

export type EventName = keyof MongocampEvents
export type MongocampEvent<N extends EventName> = MongocampEvents[N] & EventBase
export type EventListener<N extends EventName> = (event: MongocampEvent<N>) => void | Promise<void>

type HookMap = { [N in EventName]: EventListener<N> }

/** Sees every published event, also without a listener; it does not count as listener, so no expensive payload is read for it. */
export type EventObserver = (name: EventName, payload: MongocampEvents[EventName]) => void

/**
 * A hook system of the host that receives the events, e.g. the hooks of a Nitro app (`mongocamp:document:update`). `listens` tells whether
 * the host has a listener for an event, so that its expensive parts are only read when somebody waits for them.
 */
export interface EventTarget {
  listens: (name: EventName) => boolean
  call: (name: EventName, event: MongocampEvent<EventName>) => unknown
}

export class EventBus {
  readonly hooks = createHooks<HookMap>()
  private readonly listeners = new Map<EventName, number>()
  /** Listeners for some collections only (2.3.0): they make expensive payloads be read for these collections only. */
  private readonly scoped = new Map<EventName, Set<(collectionName: string) => boolean>>()
  private readonly observers = new Set<EventObserver>()
  private readonly targets = new Set<EventTarget>()

  constructor(private readonly log: (message: string, error: unknown) => void = (message, error) => console.error(message, error)) {}

  /**
   * Registers a listener; the returned function removes it. With `collections` (2.3.0) it only gets the events of the collections the
   * function accepts, and the expensive parts of an event (old values) are only read for them.
   */
  on<N extends EventName>(name: N, listener: EventListener<N>, options: { collections?: (collectionName: string) => boolean } = {}): () => void {
    const accepts = options.collections
    if (accepts === undefined) {
      this.listeners.set(name, (this.listeners.get(name) ?? 0) + 1)
    }
    else {
      this.scoped.set(name, (this.scoped.get(name) ?? new Set()).add(accepts))
    }
    const hook = accepts === undefined
      ? listener
      : (event: MongocampEvent<N>) => {
          const collectionName = (event as { collectionName?: unknown }).collectionName
          return typeof collectionName === 'string' && accepts(collectionName) ? listener(event) : undefined
        }
    const remove = this.hooks.hook(name, hook as HookMap[N])
    let removed = false
    return () => {
      if (!removed) {
        removed = true
        if (accepts === undefined) {
          this.listeners.set(name, (this.listeners.get(name) ?? 1) - 1)
        }
        else {
          this.scoped.get(name)?.delete(accepts)
        }
        remove()
      }
    }
  }

  private hasListener(name: EventName): boolean {
    return (this.listeners.get(name) ?? 0) > 0 || (this.scoped.get(name)?.size ?? 0) > 0
  }

  /** Registers an observer (metrics); the returned function removes it. */
  observe(observer: EventObserver): () => void {
    this.observers.add(observer)
    return () => {
      this.observers.delete(observer)
    }
  }

  /** Sends the events to a hook system of the host (`forwardToNitro`); the returned function stops it. */
  forward(target: EventTarget): () => void {
    this.targets.add(target)
    return () => {
      this.targets.delete(target)
    }
  }

  private targetsFor(name: EventName): EventTarget[] {
    return [...this.targets].filter((target) => {
      try {
        return target.listens(name)
      }
      catch {
        return true
      }
    })
  }

  /** Whether anybody listens, so that an expensive payload (old values of documents) is only read when needed. */
  has(name: EventName, collectionName?: string): boolean {
    if ((this.listeners.get(name) ?? 0) > 0 || this.targetsFor(name).length > 0) {
      return true
    }
    const scoped = this.scoped.get(name)
    return scoped !== undefined && collectionName !== undefined && [...scoped].some(accepts => accepts(collectionName))
  }

  /** Sends an event without waiting for the listeners; a failure of a listener is logged. */
  publish<N extends EventName>(name: N, payload: MongocampEvents[N]): void {
    for (const observer of this.observers) {
      try {
        observer(name, payload)
      }
      catch (error) {
        this.log(`an observer failed for event <${name}>`, error)
      }
    }
    const targets = this.targetsFor(name)
    if (!this.hasListener(name) && targets.length === 0) {
      return
    }
    const event = { ...payload, id: randomUUID(), eventDate: new Date(), name } as MongocampEvent<N>
    for (const target of targets) {
      try {
        Promise.resolve(target.call(name, event as MongocampEvent<EventName>)).catch(error => this.log(`a hook failed for event <${name}>`, error))
      }
      catch (error) {
        this.log(`a hook failed for event <${name}>`, error)
      }
    }
    if (!this.hasListener(name)) {
      return
    }
    try {
      // callHook takes the arguments of the listener
      const result = (this.hooks.callHook as (name: N, event: MongocampEvent<N>) => Promise<unknown>)(name, event)
      Promise.resolve(result).catch(error => this.log(`could not publish event <${name}>`, error))
    }
    catch (error) {
      this.log(`could not publish event <${name}>`, error)
    }
  }
}
