import type { MongocampServer } from '../server'
import type { EventName, MongocampEvent } from './bus'
import type { InterceptorName, WriteInterceptorPayloads } from './interceptors'

/**
 * The events of the server as hooks of a Nitro app (or any `hookable` instance): `mongocamp:document:update`, ... and `mongocamp:ready` with
 * the server once it is started. The before-hooks of the writes (`mongocamp:document:beforeInsert`, ...) are awaited and may change the
 * payload in place or refuse the write by throwing (see `WriteInterceptors`). An extension of an application is then a plain Nitro plugin:
 *
 *   export default definePlugin((nitroApp) => {
 *     nitroApp.hooks.hook('mongocamp:ready', server => server.use(metrics()))
 *     nitroApp.hooks.hook('mongocamp:document:delete', event => audit(event))
 *     nitroApp.hooks.hook('mongocamp:document:beforeInsert', ({ documents, user }) => documents.forEach(d => d.createdBy = user.userId))
 *   })
 */
export type MongocampHooks = {
  'mongocamp:ready': (server: MongocampServer) => void | Promise<void>
} & {
  [N in EventName as `mongocamp:${N}`]: (event: MongocampEvent<N>) => void | Promise<void>
} & {
  [N in InterceptorName as `mongocamp:${N}`]: (payload: WriteInterceptorPayloads[N]) => void | Promise<void>
}

/** The part of `hookable` (Nitro's `nitroApp.hooks`) the bridge needs. */
export interface HookSystem {
  // method syntax: the typed `callHook` of Nitro (`HookableCore<NitroRuntimeHooks>`) is accepted
  callHook(name: string, ...args: unknown[]): unknown
}

export const HookPrefix = 'mongocamp:'

/**
 * Whether the hook system has a listener for a hook. `hookable` keeps its listeners in `_hooks`; without that table (another
 * implementation) every hook counts as listened to, so the events are always complete.
 */
function listens(hooks: HookSystem, name: string): boolean {
  const table = (hooks as { _hooks?: Record<string, unknown[] | undefined> })._hooks
  return table === undefined || (table[name]?.length ?? 0) > 0
}

/** Calls `mongocamp:<event>` for every event of the server that has a hook listener; the returned function stops it. */
export function forwardEventsToHooks(server: Pick<MongocampServer, 'events'>, hooks: HookSystem): () => void {
  return server.events.forward({
    listens: name => listens(hooks, `${HookPrefix}${name}`),
    call: (name, event) => hooks.callHook(`${HookPrefix}${name}`, event),
  })
}

/**
 * Runs `mongocamp:document:beforeInsert`, ... of the hook system as interceptors of the writes (awaited, an error refuses the write); only
 * hooks with a listener cost anything. The returned function stops it.
 */
export function forwardInterceptorsToHooks(server: Pick<MongocampServer, 'interceptors'>, hooks: HookSystem): () => void {
  return server.interceptors.forward({
    listens: name => listens(hooks, `${HookPrefix}${name}`),
    call: (name, payload) => hooks.callHook(`${HookPrefix}${name}`, payload),
  })
}

type HookFunction = (name: string, fn: (...args: never[]) => unknown) => unknown

/**
 * 3.1.0: a `mongocamp:ready` listener registered after the server is ready (a Nitro plugin that runs after one that already awaited
 * `useMongocampCore()`) is called at once with the server, instead of never. An error of such a late listener is logged. The returned
 * function restores the `hook` method of the hook system.
 */
function replayReadyToLateListeners(server: MongocampServer, hooks: HookSystem): () => void {
  const target = hooks as HookSystem & { hook?: HookFunction }
  const original = target.hook
  if (typeof original !== 'function') {
    return () => {}
  }
  const name = `${HookPrefix}ready`
  const patched: HookFunction = function (this: unknown, hookName, fn) {
    const result = original.call(this, hookName, fn)
    if (hookName === name && typeof fn === 'function') {
      Promise.resolve()
        .then(() => (fn as (server: MongocampServer) => unknown)(server))
        .catch(error => server.context.logger.error(`[mongocamp] a late listener of ${name} failed`, error))
    }
    return result
  }
  target.hook = patched
  return () => {
    if (target.hook === patched) {
      target.hook = original
    }
  }
}

/**
 * Connects a started server with the hooks of its host: forwards the events and the interceptors, and calls `mongocamp:ready` (awaited, so
 * features that the plugins switch on are active before the first request is answered). Listeners of `mongocamp:ready` registered later
 * (3.1.0) are called at once with the server.
 */
export async function connectHooks(server: MongocampServer, hooks: HookSystem): Promise<() => void> {
  const stopEvents = forwardEventsToHooks(server, hooks)
  const stopInterceptors = forwardInterceptorsToHooks(server, hooks)
  // before the call: `callHook` runs a copy of the listeners, so one registered while it runs is replayed, not lost
  const stopReplay = replayReadyToLateListeners(server, hooks)
  await hooks.callHook(`${HookPrefix}ready`, server)
  return () => {
    stopEvents()
    stopInterceptors()
    stopReplay()
  }
}
