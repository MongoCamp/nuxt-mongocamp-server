import { isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { addCustomTab } from '@nuxt/devtools-kit'
import { addImports, addImportsDir, addPlugin, addServerHandler, addServerImports, addServerPlugin, addServerTemplate, addTypeTemplate, createResolver, defineNuxtModule, resolveFiles, updateTemplates, useLogger } from '@nuxt/kit'
import { defu } from 'defu'
import { name, version } from '../package.json'
import type { ResolvedServerOptions, ServerOptions } from './server-options'
import { resolveClientUrl, resolveServerOptions } from './server-options'
import { CollectionFilePattern, collectionDirs, CollectionsVirtualModule, collectionsServerTemplate, collectionsTypeTemplate, collectionsVirtualModuleTypes, definitionsServerTemplate, definitionsVirtualModuleTypes, MigrationsSubdir, MigrationsVirtualModule, scanCollections, SeedsSubdir, SeedsVirtualModule, subDirs, BucketsSubdir, BucketsVirtualModule, bucketsTypeTemplate } from './collections-scan'

export * from './runtime/api'
export type { ServerOptions } from './server-options'
export type { AuditEntry, CollectionFindOptions, CollectionPage, DocumentIdentity, MongocampRequestError, PaginatedCollection, TypedCollection } from './runtime/types/collection'
export type { MongocampCollectionName, MongocampDocument, MongocampDocumentInput, MongocampExpanded, MongocampExpandedDocument } from './runtime/types/collections'
export type { LiveOptions, LiveState, LiveStatus } from './runtime/types/live'

export interface ModuleOptions {
  /** The url of the MongoCamp API; with `server.enabled` it defaults to the prefix of the embedded server (2.5.0: optional then). */
  url?: string
  /** An api key for the server code (`useMongocampApi(event)`); private, never sent to the browser. Better set by env. */
  apiKey?: string
  /** Rows per page of the client composables (default 500, at least 10). */
  paginationSize?: number
  /** Refreshes the token of the session while the user is active (default false). */
  refreshToken?: boolean
  /** Milliseconds between two token refreshes (default 5000, at least 5000). */
  tokenRefreshInterval?: number
  /** Seconds the session cookie lives (default 30 days). */
  sessionMaxAge?: number
  /** The MongoCamp server embedded in the Nitro of this application. */
  server?: ServerOptions
}

declare module '@nuxt/schema' {
  interface PublicRuntimeConfig {
    mongocamp: {
      url: string
      paginationSize: number
      refreshToken: boolean
      tokenRefreshInterval: number
      sessionMaxAge: number
    }
  }
  interface RuntimeConfig {
    mongocampApiKey: string
    /** Only when the embedded server is enabled (2.5.0). */
    mongocampServer?: ResolvedServerOptions & { version: { name: string, version: string } }
  }
}

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name,
    version,
    configKey: 'mongocamp',
    compatibility: {
      nuxt: '>=4.7.0',
    },
  },

  defaults: {
    paginationSize: 500,
    refreshToken: false,
    tokenRefreshInterval: 5000,
    sessionMaxAge: 60 * 60 * 24 * 30, // 30 days
  },

  setup(options, nuxt) {
    const logger = useLogger('mongocamp')
    // the server runtime of the module is written for Nitro 3 (h3 2); Nuxt 4.7 builds with it when the application declares `nitro`
    if (nuxt.options._nitroMajor !== 3) {
      throw new Error('[mongocamp] the module needs Nitro 3: add "nitro" to the dependencies of the application (Nuxt then builds with @nuxt/nitro-v3-server)')
    }
    const server = resolveServerOptions(options.server)
    options.url = resolveClientUrl(options.url, server) ?? options.url

    // deferred to the `ready` hook, and skipped during `nuxi prepare` (`_prepare`),
    // so IDE/type-stub generation isn't broken by apps that haven't set a url yet
    nuxt.hook('ready', () => {
      if (nuxt.options._prepare)
        return
      if (!options.url || options.url.length === 0)
        throw new Error('[mongocamp] Missing required "url" module option (or enable the embedded server with "server.enabled").')
    })

    // the defaults come from `defaults`; values below the minimum fall back to it
    if (!options.paginationSize || options.paginationSize < 10) {
      logger.warn(`paginationSize of ${options.paginationSize} is below the minimum of 10, falling back to 500`)
      options.paginationSize = 500
    }
    if (!options.tokenRefreshInterval || options.tokenRefreshInterval < 5000) {
      logger.warn(`tokenRefreshInterval of ${options.tokenRefreshInterval} is below the minimum of 5000, falling back to 5000`)
      options.tokenRefreshInterval = 5000
    }
    if (!options.sessionMaxAge || options.sessionMaxAge <= 0) {
      options.sessionMaxAge = 60 * 60 * 24 * 30
    }

    nuxt.options.runtimeConfig.public.mongocamp = defu(nuxt.options.runtimeConfig.public.mongocamp,
      {
        url: options.url ?? '',
        paginationSize: options.paginationSize,
        refreshToken: options.refreshToken,
        tokenRefreshInterval: options.tokenRefreshInterval,
        sessionMaxAge: options.sessionMaxAge,
      },
    )

    nuxt.options.runtimeConfig.mongocampApiKey = nuxt.options.runtimeConfig.mongocampApiKey ?? options.apiKey ?? ''

    const { resolve } = createResolver(import.meta.url)
    const runtimeDir = resolve('./runtime')

    addImportsDir(resolve(runtimeDir, 'composables'))
    // the BSON values of decoded documents (ObjectId, Decimal128, ...) in the payload of server side rendering (2.5.0)
    addPlugin(resolve(runtimeDir, 'plugins/bson-payload'))
    // Extended JSON helpers for the documents of the server (relaxed Extended JSON since 2.0.0)
    // 3.1.0: middleware for every API of useMongocampApi()
    addImports({ name: 'addMongocampMiddleware', from: resolve(runtimeDir, 'utils/createMongocampApis') })
    addImports(['fromExtendedJson', 'toExtendedJson', 'documentId'].map(name => ({ name, from: resolve(runtimeDir, 'utils/extendedJson') })))
    // server composables (2.5.0: explicit, so that an application with an external server bundles neither the core nor the driver)
    addServerImports([
      { name: 'useMongocampServerApi', from: resolve(runtimeDir, 'server/composables/mongocampServerApi') },
      // 2.8.0: useMongocampEventApi (3.0.0: the old server name useMongocampApi is removed, it matched the browser useMongocampApi())
      { name: 'useMongocampEventApi', from: resolve(runtimeDir, server.enabled ? 'server/mongocamp/embedded-api' : 'server/composables/mongocampApi') },
    ])

    if (server.enabled) {
      // private: the connection and the configuration of the embedded server, overridable by NUXT_MONGOCAMP_SERVER_* env variables;
      // 2.5.0: only with the embedded server (an external server needs neither the connection nor the configuration in the app)
      // 2.11.0: the seeds of server/mongocamp/seeds/ are upserted at the start in development (SEED_ON_START, env and config win)
      const config = { SEED_ON_START: nuxt.options.dev, ...server.config }
      nuxt.options.runtimeConfig.mongocampServer = defu(nuxt.options.runtimeConfig.mongocampServer, { ...server, config, version: { name: 'mongocamp-nitro-server', version } })
      addServerHandler({ route: `${server.prefix}/**`, handler: resolve(runtimeDir, 'server/mongocamp/handler') })
      // 2.10.0: the MongoCamp tab of the Nuxt DevTools, development only
      if (nuxt.options.dev) {
        addServerHandler({ route: '/__mongocamp_devtools/**', handler: resolve(runtimeDir, 'server/mongocamp/devtools') })
        addServerHandler({ route: '/__mongocamp_devtools', handler: resolve(runtimeDir, 'server/mongocamp/devtools') })
        addCustomTab({ name: 'mongocamp', title: 'MongoCamp', icon: 'carbon:data-base', view: { type: 'iframe', src: '/__mongocamp_devtools' } }, nuxt)
      }
      addServerPlugin(resolve(runtimeDir, 'server/mongocamp/plugin'))
      // the core of the embedded server for the server code of the application (events, job handlers, direct access)
      addServerImports([
        { name: 'useMongocampCore', from: resolve(runtimeDir, 'server/mongocamp/core') },
        // the documents of a collection with the rules of the API, in-process (2.4.0)
        { name: 'useMongocampServerCollection', from: resolve(runtimeDir, 'server/composables/mongocampServerCollection') },
        // several writes in one transaction (2.10.0)
        { name: 'useMongocampTransaction', from: resolve(runtimeDir, 'server/composables/mongocampTransaction') },
      ])
      // the typed hooks of the embedded server for the Nitro plugins of the application: nitroApp.hooks.hook('mongocamp:ready', ...)
      addTypeTemplate({
        filename: 'types/mongocamp-hooks.d.ts',
        getContents: () => [
          'import type { MongocampHooks } from \'@sfxcode/mongocamp-server-core\'',
          'declare module \'nitro/types\' {',
          '  interface NitroRuntimeHooks extends MongocampHooks {}',
          '}',
          'export {}',
        ].join('\n'),
      }, { nitro: true, nuxt: true })
      logger.info(`embedded server at ${server.prefix}`)
    }

    // declared collections (2.3.0): server/mongocamp/*.ts of the application and its layers; registered in the embedded server, typed for
    // the client (with an external server only typed, and only when collectionsDir is set)
    if (server.enabled || options.server?.collectionsDir !== undefined) {
      const dirs = collectionDirs(nuxt.options._layers, server.collectionsDir)
      const scan = () => scanCollections(dirs, dir => resolveFiles(dir, CollectionFilePattern))
      if (server.enabled) {
        addServerImports([{ name: 'defineMongocampCollection', from: '@sfxcode/mongocamp-server-core' }])
        addServerTemplate({ filename: CollectionsVirtualModule, getContents: async () => collectionsServerTemplate(await scan(), nuxt.options.rootDir) })
        addTypeTemplate({ filename: 'types/mongocamp-collections-virtual.d.ts', getContents: () => collectionsVirtualModuleTypes }, { nitro: true })
        // 2.11.0: migrations and seeds in server/mongocamp/migrations/ and server/mongocamp/seeds/ (the file name is the id)
        addServerImports(['defineMongocampMigration', 'defineMongocampSeed', 'defineMongocampBucket'].map(name => ({ name, from: '@sfxcode/mongocamp-server-core' })))
        for (const [subdir, filename, exportName] of [[MigrationsSubdir, MigrationsVirtualModule, 'migrations'], [SeedsSubdir, SeedsVirtualModule, 'seeds'], [BucketsSubdir, BucketsVirtualModule, 'buckets']] as const) {
          const subdirs = subDirs(dirs, subdir)
          addServerTemplate({ filename, getContents: async () => definitionsServerTemplate(await scanCollections(subdirs, dir => resolveFiles(dir, CollectionFilePattern)), nuxt.options.rootDir, exportName) })
        }
        addTypeTemplate({ filename: 'types/mongocamp-definitions-virtual.d.ts', getContents: () => definitionsVirtualModuleTypes }, { nitro: true })
      }
      // 2.11.0: the metadata types of the declared buckets for useMongocampBucket
      addTypeTemplate({
        filename: 'types/mongocamp-buckets.d.ts',
        getContents: async () => bucketsTypeTemplate(await scanCollections(subDirs(dirs, BucketsSubdir), dir => resolveFiles(dir, CollectionFilePattern)), join(nuxt.options.buildDir, 'types')),
      }, { nitro: true, nuxt: true })
      addTypeTemplate({
        filename: 'types/mongocamp-collections.d.ts',
        getContents: async () => collectionsTypeTemplate(await scan(), join(nuxt.options.buildDir, 'types')),
      }, { nitro: true, nuxt: true })
      // a declaration that is added or removed in development: new types (the server restarts with the change of a server file)
      nuxt.hook('builder:watch', async (event, path) => {
        // the path is relative to srcDir or rootDir depending on the Nuxt version
        const candidates = isAbsolute(path) ? [path] : [resolvePath(nuxt.options.srcDir, path), resolvePath(nuxt.options.rootDir, path)]
        // `relative` instead of a `/` prefix: the separators of Windows
        const inDir = (candidate: string) => dirs.some((dir) => {
          const rest = relative(dir, candidate)
          return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest)
        })
        if ((event === 'add' || event === 'unlink') && candidates.some(inDir)) {
          await updateTemplates({ filter: template => template.filename === 'types/mongocamp-collections.d.ts' || template.filename === 'types/mongocamp-buckets.d.ts' })
        }
      })
    }

    logger.debug('mongocamp-nuxt available')
  },
})
