import { writeFile } from 'node:fs/promises'
import { defineCommand, runMain } from 'citty'
import { collectionOf } from '../collections/names'
import { analyzeSchema, mongoJsonSchemaOf } from '../collections/schema'
import { MongoAuthHolder } from '../auth/holder'
import type { MongocampServer } from '../server'
import { createMongocampServer } from '../server'
import { CoreVersion } from '../generated/core-version'
import { declarationSource } from './zod-source'

/**
 * `mongocamp` (2.10.0): maintenance of a MongoCamp database from the command line, with the configuration of the server (the same env
 * variables: `CONNECTION_*`, `NUXT_MONGOCAMP_SERVER_CONNECTION_URI`, `AUTH_*`). The core starts without HTTP and without jobs.
 *
 *   mongocamp admin create ops --password secret     # a user with the administrator role
 *   mongocamp admin reset-password admin             # a new random password, printed once
 *   mongocamp introspect orders --out server/mongocamp/orders.ts
 *   mongocamp config diff                            # the values that are not the default, and where they come from
 *   mongocamp status                                 # the declared collections are not known here: the database, version, counts
 */

export async function withCore<T>(body: (core: MongocampServer) => Promise<T>, env: Record<string, string | undefined> = process.env): Promise<T> {
  const connectionUri = env.NUXT_MONGOCAMP_SERVER_CONNECTION_URI ?? env.MONGO_URL
  const core = await createMongocampServer({
    env,
    ...(connectionUri !== undefined ? { connectionUri } : {}),
    configRefresh: false,
    jobs: { enabled: false, refresh: false },
    featureSwitches: false,
    logger: { info: () => {}, warn: message => console.warn(message), error: (message, error) => console.error(message, error ?? '') },
  })
  try {
    return await body(core)
  }
  finally {
    await core.close()
  }
}

function mongoHolder(core: MongocampServer): MongoAuthHolder {
  const holder = core.context.auth.holder
  if (!(holder instanceof MongoAuthHolder)) {
    throw new TypeError('users are only managed with AUTH_HANDLER=mongo (static users live in AUTH_USERS)')
  }
  return holder
}

function randomPassword(): string {
  return crypto.getRandomValues(new Uint8Array(18)).reduce((text, byte) => text + byte.toString(36).padStart(2, '0'), '').slice(0, 24)
}

const adminCreate = defineCommand({
  meta: { name: 'create', description: 'Create a user with the administrator role (adminRole)' },
  args: {
    userId: { type: 'positional', required: true, description: 'The id of the new user' },
    password: { type: 'string', description: 'The password (default: a random one, printed once)' },
  },
  run: ({ args }) => withCore(async (core) => {
    const holder = mongoHolder(core)
    const password = args.password ?? randomPassword()
    if ((await holder.findUserOption(args.userId)) !== undefined) {
      throw new Error(`the user ${args.userId} exists already`)
    }
    if ((await holder.findRoles(['adminRole'])).length === 0) {
      await holder.addRole({ name: 'adminRole', isAdmin: true, collectionGrants: [] })
    }
    await holder.addUser({ userId: args.userId, password, apiKey: null, roles: ['adminRole'] })
    console.info(`created the administrator ${args.userId}${args.password === undefined ? ` with the password ${password}` : ''}`)
  }),
})

const adminResetPassword = defineCommand({
  meta: { name: 'reset-password', description: 'Set a new password for a user' },
  args: {
    userId: { type: 'positional', required: true, description: 'The id of the user' },
    password: { type: 'string', description: 'The new password (default: a random one, printed once)' },
  },
  run: ({ args }) => withCore(async (core) => {
    const password = args.password ?? randomPassword()
    const result = await mongoHolder(core).updatePassword(args.userId, password)
    if (!result.matched) {
      throw new Error(`there is no user ${args.userId}`)
    }
    console.info(`the password of ${args.userId} is set${args.password === undefined ? ` to ${password}` : ''}`)
  }),
})

const introspect = defineCommand({
  meta: { name: 'introspect', description: 'Write a declaration (server/mongocamp/<name>.ts) for an existing collection, from its documents' },
  args: {
    collection: { type: 'positional', required: true, description: 'The collection (name or database:name)' },
    out: { type: 'string', description: 'The file to write (default: print it)' },
    depth: { type: 'string', description: 'How deep objects are analysed (default 3)' },
    sample: { type: 'string', description: 'How many documents are analysed (default 1000)' },
  },
  run: ({ args }) => withCore(async (core) => {
    const target = collectionOf(core.context.database, args.collection)
    const depth = args.depth !== undefined ? Number(args.depth) : 3
    const analysis = await analyzeSchema(target, depth, args.sample !== undefined ? Number(args.sample) : 1000)
    if (analysis.count === 0) {
      throw new Error(`the collection ${args.collection} has no documents to learn from`)
    }
    const suggestion = mongoJsonSchemaOf(analysis, { depth })
    const source = declarationSource(target.collectionName, suggestion.validator.$jsonSchema, suggestion.warnings)
    if (args.out === undefined) {
      process.stdout.write(source)
      return
    }
    await writeFile(args.out, source)
    console.info(`wrote ${args.out} (${analysis.sample} of ${analysis.count} documents)`)
  }),
})

const configDiff = defineCommand({
  meta: { name: 'diff', description: 'The configurations that are not the default, with their source (env, stored, ...)' },
  args: { json: { type: 'boolean', description: 'As JSON' } },
  run: ({ args }) => withCore(async (core) => {
    const changed = (await core.context.configurations.list()).filter(entry => !entry.isDefault)
    if (args.json) {
      console.info(JSON.stringify(changed.map(({ key, value, defaultValue, source }) => ({ key, value, defaultValue, source })), null, 2))
      return
    }
    if (changed.length === 0) {
      console.info('every configuration has its default value')
      return
    }
    for (const entry of changed) {
      console.info(`${entry.key} = ${JSON.stringify(entry.value)} (${entry.source}; default ${JSON.stringify(entry.defaultValue ?? '(generated)')})`)
    }
  }),
})

const status = defineCommand({
  meta: { name: 'status', description: 'The database, the version of MongoDB and of the core, the collections and their documents' },
  args: { json: { type: 'boolean', description: 'As JSON' } },
  run: ({ args }) => withCore(async (core) => {
    const db = core.context.database.db()
    const build = await db.admin().command({ buildInfo: 1 }) as { version?: string }
    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(entry => entry.name).filter(name => !name.startsWith('system.')).sort()
    const collections = await Promise.all(names.map(async name => ({ name, documents: await db.collection(name).estimatedDocumentCount() })))
    const result = { database: db.databaseName, mongoDb: build.version ?? 'unknown', core: CoreVersion.version, collections }
    if (args.json) {
      console.info(JSON.stringify(result, null, 2))
      return
    }
    console.info(`database ${result.database} on MongoDB ${result.mongoDb}, core ${result.core}`)
    for (const collection of collections) {
      console.info(`  ${collection.name}: ${collection.documents}`)
    }
  }),
})

export const main = defineCommand({
  meta: { name: 'mongocamp', version: CoreVersion.version, description: 'Maintenance of a MongoCamp database (configuration from the env)' },
  subCommands: {
    admin: defineCommand({ meta: { name: 'admin', description: 'Users with the administrator role' }, subCommands: { 'create': adminCreate, 'reset-password': adminResetPassword } }),
    introspect,
    config: defineCommand({ meta: { name: 'config', description: 'The configuration of the server' }, subCommands: { diff: configDiff } }),
    status,
  },
})

export function run(): Promise<void> {
  return runMain(main)
}
