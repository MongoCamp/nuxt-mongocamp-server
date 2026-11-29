import { addImports, addImportsDir, addServerHandler, addServerImports, addServerImportsDir, addServerPlugin, addTypeTemplate, createResolver, defineNuxtModule } from '@nuxt/kit'
import { defu } from 'defu'
import { consola } from 'consola'
import { name, version } from '../package.json'
import type { ResolvedServerOptions, ServerOptions } from './server-options'
import { resolveClientUrl, resolveServerOptions } from './server-options'

export * from './runtime/api'
export type { ServerOptions } from './server-options'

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

    consola.success('mongocamp-nuxt available')
  },
})
