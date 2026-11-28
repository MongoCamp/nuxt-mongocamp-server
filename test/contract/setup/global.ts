import { randomBytes } from 'node:crypto'
import { MongoClient } from 'mongodb'
import type { Server } from 'srvx'
import { serve } from 'srvx'
import type { TestProject } from 'vitest/node'
import { createMongocampServer } from '@sfxcode/mongocamp-server-core'
import type { MongocampServer } from '@sfxcode/mongocamp-server-core'
import { adminCredentials, CountingTestJob, seedTestData, seedUsersAndRoles, testUserCredentials } from './seed'

declare module 'vitest' {
  export interface ProvidedContext {
    contractTarget: {
      baseUrl: string
      admin: { user: string, password: string }
      testUser: { user: string, password: string }
      /** The database of the collections `locations` and `companies` (`geodata` in mongocamp-server). */
      geodataDatabase: string
      /** Set when the suite runs against the in-process server; external targets have no direct database access. */
      mongoUrl?: string
      database?: string
    }
  }
}

/**
 * Starts the target of the contract suite: an external server (`BASE_URL` + `BASE_PREFIX`, credentials via `ADMIN_USER` /
 * `ADMIN_PASSWORD` and `TEST_USER` / `TEST_PASSWORD`) or the core in process on a random port, against a new database that is dropped afterwards.
 */
export default async function setup(project: TestProject) {
  if (process.env.BASE_URL) {
    project.provide('contractTarget', {
      baseUrl: `${process.env.BASE_URL.replace(/\/$/, '')}${process.env.BASE_PREFIX ?? ''}`,
      admin: {
        user: process.env.ADMIN_USER ?? adminCredentials.user,
        password: process.env.ADMIN_PASSWORD ?? adminCredentials.password,
      },
      testUser: {
        user: process.env.TEST_USER ?? testUserCredentials.user,
        password: process.env.TEST_PASSWORD ?? testUserCredentials.password,
      },
      geodataDatabase: process.env.GEODATA_DATABASE ?? 'geodata',
      // the default database of the target (CONNECTION_DATABASE), `test` like the Scala test server when not given
      ...(process.env.DATABASE ? { database: process.env.DATABASE } : {}),
    })
    return
  }

  const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
  const database = `mongocamp_contract_${randomBytes(4).toString('hex')}`
  const client = new MongoClient(mongoUrl)
  await client.connect()
  const geodataDatabase = `${database}_geodata`
  await seedUsersAndRoles(client.db(database), geodataDatabase)
  await seedTestData(client.db(database), client.db(geodataDatabase))
  // the job of mongocamp-test-server `CountingTestJob`, every five seconds; its runs are counted in the collection jobRuns
  await client.db(database).collection('mc_jobs').insertOne({ ...CountingTestJob })

  let core: MongocampServer | undefined
  let http: Server | undefined
  try {
    core = await createMongocampServer({
      // configuration tests change stored values; the shared server must not pick them up while other files run
      configRefresh: false,
      jobs: {
        refresh: false,
        handlers: {
          [CountingTestJob.className]: async (run) => {
            await client.db(database).collection('jobRuns').insertOne({ job: run.config.name, manual: run.manual, at: run.startedAt })
          },
        },
      },
      env: {},
      connectionUri: mongoUrl,
      config: { CONNECTION_DATABASE: database },
    })
    http = serve({ fetch: core.fetch, port: 0, hostname: '127.0.0.1', silent: true })
    await http.ready()
  }
  catch (error) {
    await client.db(database).dropDatabase()
    await client.db(`${database}_geodata`).dropDatabase()
    await client.close()
    throw error
  }

  project.provide('contractTarget', {
    baseUrl: http.url!.replace(/\/$/, ''),
    admin: { user: adminCredentials.user, password: adminCredentials.password },
    testUser: { user: testUserCredentials.user, password: testUserCredentials.password },
    geodataDatabase,
    mongoUrl,
    database,
  })

  return async () => {
    await http?.close(true)
    await core?.close()
    await client.db(database).dropDatabase()
    await client.db(geodataDatabase).dropDatabase()
    await client.close()
  }
}
