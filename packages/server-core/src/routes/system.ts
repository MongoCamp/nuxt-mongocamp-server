import type { H3 } from 'h3'
import type { Schemas } from '../api-types'
import { decodeAny, jsonResponse } from '../bson/json'
import type { ConfigKey } from '../config/definitions'
import { SecretKeys, SecretMask, toStored } from '../config/persistence'
import type { MongocampContext } from '../context'
import { MongocampError } from '../http/errors'
import { asObject } from '../http/validate'
import { capabilities, clusterInformation, systemStats } from '../system/info'
import { booleanQuery, pathParam, queryParams, readJson } from '../http/input'

/** The time between the answer of `DELETE /system` and the stop of the process (the Scala server waited one second). */
export const ShutdownDelayMillis = 1000

/** `ConfigurationRoutes.scala`: settings, configurations and the shutdown, all for administrators. */
export function registerConfigurationRoutes(app: H3, context: MongocampContext): void {
  const { auth, config, configurations } = context

  app.get('/system/settings', async (event) => {
    await auth.requireAdmin(event.req)
    const values = Object.fromEntries(config.allDefinitions()
      .map((definition) => {
        const value = toStored(definition.type, config.get(definition.key as ConfigKey))
        return [definition.key, SecretKeys.has(definition.key) && value !== null && value !== '' ? SecretMask : value] as const
      })
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    return jsonResponse({
      configurations: values,
    } satisfies Schemas['SettingsResponse'])
  })

  app.get('/system/configurations', async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse(await configurations.list())
  })

  app.get('/system/configurations/:configurationKey', async (event) => {
    await auth.requireAdmin(event.req)
    const configuration = await configurations.get(pathParam(event, 'configurationKey'))
    if (!configuration) {
      // 2.0.0; 1.x answered 200 null
      throw MongocampError.notFound('configuration not found')
    }
    return jsonResponse(configuration)
  })

  app.patch('/system/configurations/:configurationKey', async (event) => {
    await auth.requireAdmin(event.req)
    const body = asObject(await readJson(event))
    if (!('value' in body)) {
      throw MongocampError.decodeFailure('body', 'field value')
    }
    const key = pathParam(event, 'configurationKey')
    // 2.0.0: the reasons as status (1.x answered 200 false for all of them)
    const definition = config.definition(key)
    if (!definition) {
      throw MongocampError.notFound('configuration not found')
    }
    if (!definition.persistent) {
      throw MongocampError.badRequest(`${key} cannot be changed at runtime, it is read at the start only`)
    }
    if (config.overrideOf(key) === 'env') {
      throw MongocampError.badRequest(`${key} is set by the environment and cannot be changed`)
    }
    const updated = await configurations.update(key, decodeAny(body.value))
    return jsonResponse({ value: updated } satisfies Schemas['JsonValue_Boolean'])
  })

  // 2.6.0: the default value again; it is stored like a value that was never changed
  app.delete('/system/configurations/:configurationKey', async (event) => {
    await auth.requireAdmin(event.req)
    const key = pathParam(event, 'configurationKey')
    const definition = config.definition(key)
    if (!definition) {
      throw MongocampError.notFound('configuration not found')
    }
    if (!definition.persistent) {
      throw MongocampError.badRequest(`${key} cannot be changed at runtime, it is read at the start only`)
    }
    if (config.overrideOf(key) === 'env') {
      throw MongocampError.badRequest(`${key} is set by the environment and cannot be changed`)
    }
    if (typeof definition.defaultValue === 'function') {
      throw MongocampError.badRequest(`${key} has a generated default and cannot be reset`)
    }
    return jsonResponse({ value: await configurations.reset(key) } satisfies Schemas['JsonValue_Boolean'])
  })

  app.delete('/system', async (event) => {
    await auth.requireAdmin(event.req)
    const shutdown = context.shutdown
    if (!shutdown) {
      throw MongocampError.badRequest('the server is part of an application and cannot be stopped by a request')
    }
    const force = booleanQuery(queryParams(event), 'force', false)
    // the answer goes out first
    setTimeout(() => {
      Promise.resolve(shutdown(force)).catch(() => undefined)
    }, force ? 0 : ShutdownDelayMillis)
    return jsonResponse({ value: true } satisfies Schemas['JsonValue_Boolean'])
  })
}

/** `SystemRoutes.scala`: cluster, info and stats for administrators, the capabilities for every logged in user. */
export function registerSystemRoutes(app: H3, context: MongocampContext): void {
  const { auth, config, database } = context

  app.get('/system/cluster', async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse(clusterInformation())
  })

  app.get('/system/info', async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse(await context.systemInfo.get())
  })

  app.get('/system/stats', async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse(await systemStats(database.db('admin')))
  })

  app.get('/system/capabilities', async (event) => {
    await auth.authenticate(event.req)
    return jsonResponse(await capabilities(config, context.version.version, context.systemInfo))
  })
}
