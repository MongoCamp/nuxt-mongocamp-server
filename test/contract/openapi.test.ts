import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { isInProcess, request, startExtraServer } from './setup/target'

// the plan's `OpenApiSuite`: every operation of openapi/docs.yaml has a route, and every route belongs to an operation (or is one of the
// documented extras: the spec and its UI, the monitoring of the former micrometer plugin)

const spec = parse(readFileSync(new URL('../../openapi/docs.yaml', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, unknown>> }
const methods = ['get', 'put', 'post', 'patch', 'delete']
const operations = Object.entries(spec.paths).flatMap(([path, item]) => Object.keys(item).filter(method => methods.includes(method)).map(method => ({ method: method.toUpperCase(), path })))

/** Sample values for the path parameters. */
function samplePath(path: string): string {
  return path.replaceAll(/\{([^}]+)\}/g, (_, name: string) => (name === 'fileId' ? '0123456789abcdef01234567' : name === 'duration' ? '90s' : `sample_${name}`))
}

const routeMissing = (status: number, body: string) => status === 404 && body.includes('Cannot find any route')

describe('OpenAPI spec and routes', () => {
  it(`has a route for each of the ${operations.length} operations`, async () => {
    expect(operations.length).toBeGreaterThanOrEqual(93)
    const missing: string[] = []
    // 3.0.0: the routes of opt-in features exist only when they are on (checked below with an extra server that switches them on)
    const optIn = (path: string) => path === '/auth/refresh-token' || path.startsWith('/auth/sessions')
      || ['/auth/register', '/auth/verify-email', '/auth/request-verification', '/auth/invite', '/auth/request-password-reset', '/auth/reset-password', '/auth/passwordless/request', '/auth/passwordless/login'].includes(path)
    for (const { method, path } of operations.filter(operation => !optIn(operation.path))) {
      const response = await request(samplePath(path), { method })
      if (routeMissing(response.status, await response.text())) {
        missing.push(`${method} ${path}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('declares extendedJson on every operation that answers documents or a version conflict (2.8.0)', () => {
    const typed = spec as unknown as { paths: Record<string, Record<string, { operationId?: string, parameters?: Array<{ name: string }>, responses?: Record<string, unknown> }>> }
    const all = Object.values(typed.paths).flatMap(item => Object.values(item)).filter(operation => operation.operationId !== undefined)
    // a 409 of a versioned collection carries the stored document (current) in the mode of the request
    const conflicts = ['update', 'updateDocumentPartial']
    const answering = all.filter(operation => /Map_Any/.test(JSON.stringify(operation.responses?.['200'] ?? {})) || conflicts.includes(operation.operationId!))
    expect(answering.length).toBeGreaterThanOrEqual(7)
    const missing = answering.filter(operation => !(operation.parameters ?? []).some(parameter => parameter.name === 'extendedJson')).map(operation => operation.operationId)
    expect(missing).toEqual([])
  })

  it('serves the spec with the name, version and path of this server', async () => {
    const response = await request('/docs/docs.yaml', { headers: { 'x-forwarded-prefix': '/api/mongocamp-server' } })
    expect(response.headers.get('content-type')).toBe('text/yaml')
    const served = parse(await response.text()) as { info: { title: string, version: string }, servers?: Array<{ url: string }>, paths: object }
    expect(Object.keys(served.paths)).toEqual(Object.keys(spec.paths))
    expect(served.info.title).toBe('mongocamp-nitro-server')
    if (isInProcess()) {
      expect(served.servers).toEqual([{ url: '/api/mongocamp-server' }])
    }
  })

  it.runIf(isInProcess())('registers only routes of the spec beside the documented extras', async () => {
    const server = await startExtraServer({ DOCS_SWAGGER: true, METRICS_ENABLED: true, AUTH_SESSIONS: true, AUTH_REGISTRATION: 'invite', AUTH_PASSWORD_RESET: true, AUTH_PASSWORDLESS: true })
    try {
      const specRoutes = new Set(operations.map(({ method, path }) => `${method} ${path.replaceAll(/\{([^}]+)\}/g, ':$1')}`))
      const routes = server.core.routes()
      // 3.0.0: the adapter of h3's route list sees every operation of the spec (fails loudly when h3 changes its internals)
      expect([...specRoutes].filter(route => !routes.includes(route))).toEqual([])
      const extras = routes.filter(route => !specRoutes.has(route))
      expect(extras.sort()).toEqual([
        // 3.2.0: the MCP endpoint speaks JSON-RPC, it is no REST route of the spec
        'DELETE /mcp',
        'GET /docs',
        'GET /docs/docs.yaml',
        'GET /mcp',
        'GET /system/monitoring/events',
        'GET /system/monitoring/jvm',
        'GET /system/monitoring/mongodb',
        'GET /system/monitoring/prometheus',
        'GET /system/monitoring/runtime',
        'GET /system/monitoring/system',
        'POST /mcp',
      ])
      const page = await request('/docs', {}, server.baseUrl)
      const html = await page.text()
      expect(page.headers.get('content-type')).toContain('text/html')
      expect(html).toContain('data-url="docs/docs.yaml"')
      expect(html).toContain('@scalar/api-reference@1.78.1')
      expect(await (await request('/docs/', {}, server.baseUrl)).text()).toContain('data-url="docs.yaml"')
    }
    finally {
      await server.close()
    }
  })

  it.runIf(isInProcess())('has no docs routes when both docs settings are off', async () => {
    const server = await startExtraServer({ DOCS_OPENAPI: false, DOCS_SWAGGER: false })
    try {
      expect((await request('/docs/docs.yaml', {}, server.baseUrl)).status).toBe(404)
      expect(server.core.routes().some(route => route.includes('/docs'))).toBe(false)
    }
    finally {
      await server.close()
    }
  })
})
