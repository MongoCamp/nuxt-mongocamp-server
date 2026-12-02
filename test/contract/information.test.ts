import { describe, expect, it } from 'vitest'
import { apis, request } from './setup/target'

// ported from mongocamp-server `tests/InformationSuite.scala`
describe('GET /version', () => {
  it('answers without authentication through the generated client', async () => {
    const version = await apis().systemApi.version()
    expect(version.name).toBeTypeOf('string')
    expect(version.name.length).toBeGreaterThan(0)
    expect(version.version).toMatch(/^\d+\.\d+\.\d+/)
    expect(version.builtAt).toBeInstanceOf(Date)
    expect(Number.isNaN(version.builtAt.getTime())).toBe(false)
  })

  it('writes builtAt as an ISO-8601 instant', async () => {
    const response = await request('/version')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    const body = await response.json() as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['builtAt', 'core', 'name', 'version'])
    expect(body.builtAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/)
  })

  it('names the core and its version (2.8.0)', async () => {
    const body = await (await request('/version')).json() as { core: { name: string, version: string } }
    expect(body.core.name).toBe('@sfxcode/mongocamp-server-core')
    expect(body.core.version).toMatch(/^\d+\.\d+\.\d+/)
    expect((await apis().systemApi.version()).core).toEqual(body.core)
  })
})

describe('unknown routes', () => {
  it('answer 404 with an ErrorDescription and the error headers', async () => {
    const response = await request('/this/route/does/not/exist')
    expect(response.status).toBe(404)
    const body = await response.json() as Record<string, unknown>
    expect(body).toHaveProperty('code')
    expect(body).toHaveProperty('msg')
    expect(body).toHaveProperty('additionalInfo')
    expect(response.headers.get('x-error-code')).toBe(String(body.code))
  })
})
