# Jobs

Jobs are documents in `<AUTH_PREFIX>jobs` (`mc_jobs`), managed with `/system/jobs` (`useMongocampApiJobs()`). Each job names a **handler** by its `className` and runs on a cron schedule.

```json
{
  "name": "NightlyReport",
  "group": "Reports",
  "className": "my.app.ReportJob",
  "description": "Sends the report",
  "cronExpression": "0 0 2 * * *",
  "priority": 1
}
```

## Cron expressions

The syntax is that of [croner](https://croner.56k.guru), with an optional seconds field:

| Expression | Meaning |
| --- | --- |
| `*/5 * * * * *` | every 5 seconds |
| `0 */5 * * * *` | every 5 minutes |
| `0 0 2 * * *` | daily at 02:00 |
| `@daily`, `@hourly` | shortcuts |
| `0 0 12 * * 5L` | 12:00 on the last Friday of the month |

Quartz syntax (`0 0/5 * ? * * *`) from the Scala server is not accepted. Stored jobs with a Quartz expression are listed as not scheduled, with the reason. Update them with `PATCH /system/jobs/{group}/{name}`. An invalid expression answers `400`.

## Handlers

A handler is a function that receives the run:

```ts
import type { JobHandler } from '@sfxcode/mongocamp-server-core'

const report: JobHandler = async ({ config, startedAt, manual }) => {
  await sendReport(startedAt)
}

await createMongocampServer({
  jobs: {
    handlers: { 'my.app.ReportJob': report },
    enabled: true, // false: do not run jobs on their schedule in this instance
  },
})
```

`GET /system/jobs/classes` lists the registered handler names. A job whose class has no handler cannot be added (`404`, code `4042`). `POST /system/jobs/{group}/{name}` runs a job immediately (`manual: true`). Every run publishes `job:executed`.

The server registers one job itself: **`CleanUpTokenJob`** (class `dev.mongocamp.server.jobs.CleanUpTokenJob`, every five minutes) removes expired tokens.

### Handlers in a Nuxt app

The embedded server is created by the module, so register handlers after its start with `registerJobHandler`. Do this in a Nitro plugin:

```ts
// server/plugins/jobs.ts
import { definePlugin } from 'nitro'

export default definePlugin(async () => {
  const core = await useMongocampCore()
  core.registerJobHandler('my.app.ReportJob', async ({ startedAt }) => {
    await sendReport(startedAt)
  })
})
```

Registering a handler schedules the stored jobs of that class right away, and adds it to `GET /system/jobs/classes`. `registerJobHandler` returns a function that removes the handler and stops those jobs again. It works the same on a server you host yourself.

## Several instances

Every instance with an active scheduler runs the jobs. Quartz was clustered, croner is not. Switch the scheduler off in all but one instance, or write handlers that can run concurrently:

| Host | Switch |
| --- | --- |
| Standalone server | `JOBS_ENABLED=false` |
| Nuxt module | `server.jobs: false`, or `JOBS_ENABLED=false` |
| Own host | `jobs: { enabled: false }`, or `JOBS_ENABLED=false` |

An instance with the scheduler off still lists the jobs and runs them by request (`POST /system/jobs/{group}/{name}`). `JOBS_ENABLED` is not stored in the database, because a stored value would switch off every instance.
