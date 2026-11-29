import { isAbsolute, join, resolve as resolvePath } from 'node:path'
import { addImports, addImportsDir, addServerHandler, addServerImports, addServerImportsDir, addServerPlugin, addServerTemplate, addTypeTemplate, createResolver, defineNuxtModule, resolveFiles, updateTemplates } from '@nuxt/kit'
import { defu } from 'defu'
import { consola } from 'consola'
import { name, version } from '../package.json'
import type { ResolvedServerOptions, ServerOptions } from './server-options'
import { resolveClientUrl, resolveServerOptions } from './server-options'
import { CollectionFilePattern, collectionDirs, CollectionsVirtualModule, collectionsServerTemplate, collectionsTypeTemplate, collectionsVirtualModuleTypes, scanCollections } from './collections-scan'

export * from './runtime/api'
export type { ServerOptions } from './server-options'
export type { AuditEntry, CollectionFindOptions, CollectionPage, DocumentIdentity, MongocampRequestError, PaginatedCollection, TypedCollection } from './runtime/composables/mongocampCollection'
export type { MongocampCollectionName, MongocampDocument, MongocampDocumentInput } from './runtime/types/collections'
export type { LiveOptions, LiveState, LiveStatus } from './runtime/composables/mongocampLive'

export interface ModuleOptions {
  /** The url of the MongoCamp API; with `server.enabled` it defaults to the prefix of the embedded server. */
  url: string
  apiKey?: string
  paginationSize?: number
  refreshToken?: boolean
  tokenRefreshInterval: number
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
    mongocampServer: ResolvedServerOptions & { version: { name: string, version: string } }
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

  setup(options, nuxt) {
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

    if (options.paginationSize !== undefined && options.paginationSize < 10)
      consola.warn(`[mongocamp] paginationSize of ${options.paginationSize} is below the minimum of 10, falling back to 500`)
    if (!options.paginationSize || options.paginationSize < 10)
      options.paginationSize = 500

    if (options.tokenRefreshInterval !== undefined && options.tokenRefreshInterval < 5000)
      consola.warn(`[mongocamp] tokenRefreshInterval of ${options.tokenRefreshInterval} is below the minimum of 5000, falling back to 5000`)
    if (!options.tokenRefreshInterval || options.tokenRefreshInterval < 5000)
      options.tokenRefreshInterval = 5000

    if (options.refreshToken === undefined) {
      consola.warn('[mongocamp] "refreshToken" module option is not set, falling back to false (no auto token refresh)')
      options.refreshToken = false
    }

    if (!options.sessionMaxAge || options.sessionMaxAge <= 0)
      options.sessionMaxAge = 60 * 60 * 24 * 30 // 30 days

    nuxt.options.runtimeConfig.public.mongocamp = defu(nuxt.options.runtimeConfig.public.mongocamp,
      {
        url: options.url,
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
    // Extended JSON helpers for the documents of the server (relaxed Extended JSON since 2.0.0)
    addImports(['fromExtendedJson', 'toExtendedJson', 'documentId'].map(name => ({ name, from: resolve(runtimeDir, 'utils/extendedJson') })))
    addServerImportsDir(resolve(runtimeDir, 'server/composables'))

    // private: the connection and the configuration of the embedded server, overridable by NUXT_MONGOCAMP_SERVER_* env variables
    nuxt.options.runtimeConfig.mongocampServer = defu(nuxt.options.runtimeConfig.mongocampServer, { ...server, version: { name: 'mongocamp-nitro-server', version } })
    if (server.enabled) {
      addServerHandler({ route: `${server.prefix}/**`, handler: resolve(runtimeDir, 'server/mongocamp/handler') })
      addServerPlugin(resolve(runtimeDir, 'server/mongocamp/plugin'))
      // the core of the embedded server for the server code of the application (events, job handlers, direct access)
      addServerImports([{ name: 'useMongocampCore', from: resolve(runtimeDir, 'server/mongocamp/core') }])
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
      consola.info(`[mongocamp] embedded server at ${server.prefix}`)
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
      }
      addTypeTemplate({
        filename: 'types/mongocamp-collections.d.ts',
        getContents: async () => collectionsTypeTemplate(await scan(), join(nuxt.options.buildDir, 'types')),
      }, { nitro: true, nuxt: true })
      // a declaration that is added or removed in development: new types (the server restarts with the change of a server file)
      nuxt.hook('builder:watch', async (event, path) => {
        // the path is relative to srcDir or rootDir depending on the Nuxt version
        const candidates = isAbsolute(path) ? [path] : [resolvePath(nuxt.options.srcDir, path), resolvePath(nuxt.options.rootDir, path)]
        if ((event === 'add' || event === 'unlink') && candidates.some(candidate => dirs.some(dir => candidate.startsWith(`${dir}/`)))) {
          await updateTemplates({ filter: template => template.filename === 'types/mongocamp-collections.d.ts' })
        }
      })
    }

    consola.success('mongocamp-nuxt available')
  },
})
