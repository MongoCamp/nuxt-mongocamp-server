import { randomUUID } from 'node:crypto'
import { createHooks } from 'hookable'
import type { Schemas } from '../api-types'
import type { UserInformation } from '../auth/model'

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

type ByUser<T = object> = { user: UserInformation } & T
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
}

export interface MongocampEvents {
  'server:started': object
  'http:requestStart': HttpRequestFields
  'http:requestCompleted': HttpRequestFields & { durationMillis: number, responseCode: number }
  'config:update': { key: string, newValue: unknown, oldValue: unknown, callingMethod: string }

  'user:login': ByUser
  'user:logout': ByUser
  'user:create': ByUser<{ createdUser: UserInformation }>
  'user:delete': ByUser<{ deletedUser: string }>
  'user:updatePassword': ByUser<{ changedUserId: string }>
  'user:updateApiKey': ByUser<{ changedUserId: string }>
  'user:updateRoles': ByUser<{ changedUserId: string, userRoles: string[] }>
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

  'document:create': ByUser<{ collectionName: string, insertResponse: Schemas['InsertResponse'] }>
  /** `oldValues` are read only when a listener is registered for the hook. */
  'document:update': ByUser<{ collectionName: string, updateResponse: Schemas['UpdateResponse'], oldValues: Document[] }>
  /** `softDeleted` (2.4.0): a before-hook turned the delete into an update (`instead`), the documents are still stored. */
  'document:delete': ByUser<{ collectionName: string, deleteResponse: Schemas['DeleteResponse'], oldValues: Document[], softDeleted?: boolean }>
  /** A soft-deleted document was restored (2.4.0); `oldValues` as for updates. */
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
  private readonly observers = new Set<EventObserver>()
  private readonly targets = new Set<EventTarget>()

  constructor(private readonly log: (message: string, error: unknown) => void = (message, error) => console.error(message, error)) {}

  /** Registers a listener; the returned function removes it. */
  on<N extends EventName>(name: N, listener: EventListener<N>): () => void {
    this.listeners.set(name, (this.listeners.get(name) ?? 0) + 1)
    const remove = this.hooks.hook(name, listener as HookMap[N])
    let removed = false
    return () => {
      if (!removed) {
        removed = true
        this.listeners.set(name, (this.listeners.get(name) ?? 1) - 1)
        remove()
      }
    }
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
  has(name: EventName): boolean {
    return (this.listeners.get(name) ?? 0) > 0 || this.targetsFor(name).length > 0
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
    if ((this.listeners.get(name) ?? 0) === 0 && targets.length === 0) {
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
    if ((this.listeners.get(name) ?? 0) === 0) {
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
