import { inject } from 'vitest'
import { Configuration } from '../../../src/runtime/api'
import { createMongocampApis } from '../../../src/runtime/utils/createMongocampApis'

export function target() {
  return inject('contractTarget')
}

/** The generated client of the module, so every contract test also proves that the client keeps working. */
export function apis(credentials: { accessToken?: string, apiKey?: string } = {}) {
  const { baseUrl } = target()
  return createMongocampApis(new Configuration({
    basePath: baseUrl,
    accessToken: credentials.accessToken ? () => credentials.accessToken! : undefined,
    apiKey: credentials.apiKey ? () => credentials.apiKey! : undefined,
  }))
}

/** Raw request against the target, for status codes and headers. */
export function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${target().baseUrl}${path}`, init)
}
