import { existsSync } from 'node:fs'
import { readdir, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defineCommand, runMain } from 'citty'
import { collectionOf } from '../collections/names'
import { analyzeSchema, mongoJsonSchemaOf } from '../collections/schema'
import { MongoAuthHolder } from '../auth/holder'
import type { MongocampServer } from '../server'
import { createMongocampServer } from '../server'
import { CoreVersion } from '../generated/core-version'
import type { MongocampCollectionDefinition } from '../collections/declarations'
import { collections } from '../collections/declarations'
import type { MigrationDefinition } from '../migrations/definition'
import { MigrationRunner } from '../migrations/runner'
import type { SeedDefinition } from '../migrations/seeds'
import { runSeeds } from '../migrations/seeds'
import { listBackups, restoreBackup, runBackup } from '../jobs/backup'
import { declarationSource } from './zod-source'
import { backfillEmbeddings } from '../collections/embedding'

/**
 * `mongocamp` (2.10.0): maintenance of a MongoCamp database from the command line, with the configuration of the server (the same env
 * variables: `CONNECTION_*`, `NUXT_MONGOCAMP_SERVER_CONNECTION_URI`, `AUTH_*`). The core starts without HTTP and without jobs.
 *
 *   mongocamp admin create ops --password secret     # a user with the administrator role
 *   mongocamp admin reset-password admin             # a new random password, printed once
 *   mongocamp introspect orders --out server/mongocamp/orders.ts
 *   mongocamp config diff                            # the values that are not the default, and where they come from
 *   mongocamp status                                 # the declared collections are not known here: the database, version, counts
 *   mongocamp migrate status|up|down <id>            # 2.11.0: the migrations of server/mongocamp/migrations (--dir)
 *   mongocamp seed                                   # 2.11.0: the seeds of server/mongocamp/seeds (--dir)
 *   mongocamp embed <collection>                     # 3.0.0: embed the documents without a vector of their text
 *   mongocamp backup [list]                          # 2.11.0: write a backup now, or list them
 *   mongocamp restore <id> [--into db] [--replace]   # 2.11.0: into a new database by default
 *
 * Migrations and seeds are loaded from their files (`.mjs`, `.js`, or `.ts` with the type stripping of Node); the declarations of
 * `--collections` (default `server/mongocamp`, when it exists) are registered first, so behaviours and validation apply.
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

const DefinitionFile = /\.(?:mjs|js|mts|ts)$/

/** The default exports of the files of a directory, sorted by name, with the file name as id. */
export async function loadDefinitions<T>(dir: string): Promise<Array<{ id: string, source: string, definition: T }>> {
  const absolute = resolve(dir)
  if (!existsSync(absolute)) {
    throw new Error(`the directory ${dir} does not exist`)
  }
  const files = (await readdir(absolute)).filter(file => DefinitionFile.test(file) && !file.endsWith('.d.ts')).sort()
  return Promise.all(files.map(async (file) => {
    const module = await import(pathToFileURL(join(absolute, file)).href) as { default?: T }
    if (module.default === undefined) {
      throw new Error(`${join(dir, file)} has no default export`)
    }
    return { id: basename(file, extname(file)), source: join(dir, file), definition: module.default }
  }))
}

const definitionArgs = {
  dir: { type: 'string', description: 'The directory of the files' },
  collections: { type: 'string', description: 'The directory of the declared collections (default server/mongocamp, when it exists)' },
} as const

/** Registers the declarations of the collections directory (given, or the default one when it exists). */
async function useDeclarations(core: MongocampServer, dir: string | undefined): Promise<void> {
  const collectionsDir = dir ?? 'server/mongocamp'
  if (dir === undefined && !existsSync(resolve(collectionsDir))) {
    return
  }
  const declarations = await loadDefinitions<MongocampCollectionDefinition>(collectionsDir)
  if (declarations.length > 0) {
    await core.use(collections(declarations.map(({ source, definition }) => ({ ...definition, source }))))
  }
}

async function migrationRunner(core: MongocampServer, args: { dir?: string | undefined, collections?: string | undefined }): Promise<MigrationRunner> {
  await useDeclarations(core, args.collections)
  const loaded = await loadDefinitions<MigrationDefinition>(args.dir ?? 'server/mongocamp/migrations')
  return new MigrationRunner(core.context, loaded.map(({ id, source, definition }) => ({ ...definition, id: definition.id ?? id, source })))
}

const migrateStatus = defineCommand({
  meta: { name: 'status', description: 'Every migration with its state (applied, pending, failed, changed)' },
  args: { ...definitionArgs, json: { type: 'boolean', description: 'As JSON' } },
  run: ({ args }) => withCore(async (core) => {
    const statuses = await (await migrationRunner(core, args)).status()
    if (args.json) {
      console.info(JSON.stringify(statuses, null, 2))
      return
    }
    if (statuses.length === 0) {
      console.info('no migrations')
    }
    for (const status of statuses) {
      const when = status.record?.finishedAt !== undefined ? ` ${status.record.finishedAt.toISOString()}` : ''
      console.info(`${status.state.padEnd(8)} ${status.id}${when}${status.record?.error !== undefined ? ` — ${status.record.error}` : ''}${status.defined ? '' : ' (no longer defined)'}`)
    }
  }),
})

const migrateUp = defineCommand({
  meta: { name: 'up', description: 'Apply the pending migrations (waits for an instance that runs them)' },
  args: { ...definitionArgs, to: { type: 'string', description: 'The last migration to apply' } },
  run: ({ args }) => withCore(async (core) => {
    const applied = await (await migrationRunner(core, args)).up(args.to !== undefined ? { to: args.to } : {})
    console.info(applied.length === 0 ? 'nothing to apply' : `applied ${applied.join(', ')}`)
  }),
})

const migrateDown = defineCommand({
  meta: { name: 'down', description: 'Undo an applied migration with its down()' },
  args: { ...definitionArgs, id: { type: 'positional', required: true, description: 'The id of the migration' } },
  run: ({ args }) => withCore(async (core) => {
    await (await migrationRunner(core, args)).down(args.id)
    console.info(`undid ${args.id}`)
  }),
})

const embed = defineCommand({
  meta: { name: 'embed', description: '3.0.0: embed the documents of a collection declared with embedding that have no vector of their text yet' },
  args: { collection: { type: 'positional', required: true, description: 'The declared collection' }, collections: definitionArgs.collections },
  run: ({ args }) => withCore(async (core) => {
    await useDeclarations(core, args.collections)
    const embedded = await backfillEmbeddings(core.context, args.collection, done => console.info(`${done} embedded`))
    console.info(embedded === 0 ? 'every document has its vector' : `embedded ${embedded} documents of ${args.collection}`)
  }),
})

const seed = defineCommand({
  meta: { name: 'seed', description: 'Upsert the seed documents by their keys (server/mongocamp/seeds)' },
  args: definitionArgs,
  run: ({ args }) => withCore(async (core) => {
    await useDeclarations(core, args.collections)
    const loaded = await loadDefinitions<SeedDefinition>(args.dir ?? 'server/mongocamp/seeds')
    for (const result of await runSeeds(core.context, loaded.map(({ source, definition }) => ({ ...definition, source })))) {
      console.info(`${result.collection}: ${result.inserted} inserted, ${result.updated} updated, ${result.unchanged} unchanged`)
    }
  }),
})

const backupList = defineCommand({
  meta: { name: 'list', description: 'The stored backups, newest first' },
  args: { json: { type: 'boolean', description: 'As JSON' } },
  run: ({ args }) => withCore(async (core) => {
    const backups = await listBackups(core.context)
    if (args.json) {
      console.info(JSON.stringify(backups, null, 2))
      return
    }
    if (backups.length === 0) {
      console.info('no backups')
    }
    for (const backup of backups) {
      console.info(`${backup.id}  ${backup.collections.map(entry => `${entry.name} ${entry.count}`).join(', ')}`)
    }
  }),
})

const backup = defineCommand({
  meta: { name: 'backup', description: 'Write a backup now (BACKUP_COLLECTIONS, BACKUP_DIRECTORY, BACKUP_RETENTION)' },
  args: { collections: { type: 'string', description: 'Comma separated collections (default: declared and internal ones)' } },
  subCommands: { list: backupList },
  // citty runs this after a subcommand too: nothing to do after `backup list`
  run: async ({ args, rawArgs }) => {
    if (rawArgs[0] === 'list') {
      return
    }
    await withCore(async (core) => {
      const manifest = await runBackup(core.context, args.collections !== undefined ? { collections: args.collections.split(',').map(name => name.trim()).filter(name => name !== '') } : {})
      if (manifest === undefined) {
        throw new Error('a backup is running in another instance')
      }
      console.info(`backup ${manifest.id}: ${manifest.collections.map(entry => `${entry.name} ${entry.count}`).join(', ')}`)
    })
  },
})

const restore = defineCommand({
  meta: { name: 'restore', description: 'Restore a backup, into a new database unless --into names another (existing collections need --replace)' },
  args: {
    id: { type: 'positional', required: true, description: 'The id of the backup' },
    collections: { type: 'string', description: 'Comma separated collections (default: all of the backup)' },
    into: { type: 'string', description: 'The target database (default <database>_restore_<id>)' },
    replace: { type: 'boolean', description: 'Replace collections that have documents' },
  },
  run: ({ args }) => withCore(async (core) => {
    const result = await restoreBackup(core.context, args.id, {
      ...(args.collections !== undefined ? { collections: args.collections.split(',').map(name => name.trim()).filter(name => name !== '') } : {}),
      ...(args.into !== undefined ? { into: args.into } : {}),
      replace: args.replace === true,
    })
    console.info(`restored into ${result.database}: ${result.collections.map(entry => `${entry.name} ${entry.count}`).join(', ')}`)
  }),
})

export const main = defineCommand({
  meta: { name: 'mongocamp', version: CoreVersion.version, description: 'Maintenance of a MongoCamp database (configuration from the env)' },
  subCommands: {
    admin: defineCommand({ meta: { name: 'admin', description: 'Users with the administrator role' }, subCommands: { 'create': adminCreate, 'reset-password': adminResetPassword } }),
    introspect,
    config: defineCommand({ meta: { name: 'config', description: 'The configuration of the server' }, subCommands: { diff: configDiff } }),
    status,
    migrate: defineCommand({ meta: { name: 'migrate', description: 'Migrations of server/mongocamp/migrations' }, subCommands: { status: migrateStatus, up: migrateUp, down: migrateDown } }),
    seed,
    embed,
    backup,
    restore,
  },
})

export function run(): Promise<void> {
  return runMain(main)
}
