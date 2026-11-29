# Extensions

The Scala server loaded JVM plugins at runtime (JARs from a directory, Maven or URLs). These are gone. You extend the TypeScript server with three plain mechanisms instead:

| Need | Scala server | Now |
| --- | --- | --- |
| React to changes (audit log, cache invalidation, webhooks) | event listener plugin | [Events](/extensions/events): a typed event bus on `hookable` |
| Scheduled work | Quartz job plugin | [Jobs](/extensions/jobs): handlers by class name, cron in croner syntax |
| Own endpoints | routes plugin | [Custom routes](/extensions/routes): Nitro or Nuxt routes next to the API |
| Request log, metrics | request logging and micrometer plugins | [Wide events with evlog](/extensions/monitoring#wide-events-evlog), the database request log and metrics (built in, off by default) |
| File storage | file plugin | GridFS only |

The `PLUGINS_*` settings are still listed for stored values, but they have no effect.

## Where to hook in

- **Nuxt module (embedded server)**: in a Nitro plugin through [`useMongocampCore()`](/guide/server-composables#usemongocampcore).
- **Own host**: through the options of `createMongocampServer()` and the returned `server.events`.
- **Standalone image**: it has no extension points. Build your own host from `apps/server/server.ts` with the core, or embed the server in a Nuxt app.
