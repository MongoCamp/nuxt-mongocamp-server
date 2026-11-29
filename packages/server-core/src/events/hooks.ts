import type { MongocampServer } from '../server'
import type { EventName, MongocampEvent } from './bus'

/**
 * The events of the server as hooks of a Nitro app (or any `hookable` instance): `mongocamp:document:update`, ... and `mongocamp:ready` with
 * the server once it is started. An extension of an application is then a plain Nitro plugin:
 *
 *   export default definePlugin((nitroApp) => {
 *     nitroApp.hooks.hook('mongocamp:ready', server => server.use(metrics()))
 *     nitroApp.hooks.hook('mongocamp:document:delete', event => audit(event))
 *   })
 */
export type MongocampHooks = {
  'mongocamp:ready': (server: MongocampServer) => void | Promise<void>
} & {
  [N in EventName as `mongocamp:${N}`]: (event: MongocampEvent<N>) => void | Promise<void>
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
 * Connects a started server with the hooks of its host: forwards the events and calls `mongocamp:ready` (awaited, so features that the
 * plugins switch on are active before the first request is answered).
 */
export async function connectHooks(server: MongocampServer, hooks: HookSystem): Promise<() => void> {
  const stop = forwardEventsToHooks(server, hooks)
  await hooks.callHook(`${HookPrefix}ready`, server)
  return stop
}
