import { describe, expect, it } from 'vitest'
import { DefaultServerPrefix, normalizePrefix, resolveClientUrl, resolveServerOptions } from '../src/server-options'
import { toCoreRequest } from '../src/runtime/server/mongocamp/core'

describe('option server of the module', () => {
  it('is off by default with the default prefix', () => {
    expect(resolveServerOptions(undefined)).toEqual({ enabled: false, prefix: DefaultServerPrefix, connectionUri: '', config: {}, jobs: true, requestLogging: false, metrics: false, collectionsDir: 'mongocamp' })
    expect(resolveServerOptions({ enabled: true, prefix: 'mongo/', jobs: false, config: { CONNECTION_DATABASE: 'x' } }))
      .toEqual({ enabled: true, prefix: '/mongo', connectionUri: '', config: { CONNECTION_DATABASE: 'x' }, jobs: false, requestLogging: false, metrics: false, collectionsDir: 'mongocamp' })
  })

  it('normalizes the prefix and refuses the root', () => {
    expect(normalizePrefix('/api/db//')).toBe('/api/db')
    expect(normalizePrefix(' api ')).toBe('/api')
    expect(() => normalizePrefix('/')).toThrow('root')
  })

  it('takes the given url, else the prefix of the embedded server', () => {
    const embedded = resolveServerOptions({ enabled: true })
    expect(resolveClientUrl('https://db.example.com', embedded)).toBe('https://db.example.com')
    expect(resolveClientUrl('', embedded)).toBe(DefaultServerPrefix)
    expect(resolveClientUrl(undefined, resolveServerOptions({}))).toBeUndefined()
  })
})

describe('requests of the embedded server', () => {
  it('removes the prefix and keeps method, query, headers and body', async () => {
    const request = new Request('http://app.local/api/mongocamp-server/mongodb/collections/a/documents?filter=x', { method: 'PUT', headers: { authorization: 'Bearer t' }, body: '{"a":1}' })
    const core = toCoreRequest(request, '/api/mongocamp-server')
    expect(core.url).toBe('http://app.local/mongodb/collections/a/documents?filter=x')
    expect([core.method, core.headers.get('authorization'), await core.text()]).toEqual(['PUT', 'Bearer t', '{"a":1}'])
    expect(new URL(toCoreRequest(new Request('http://app.local/api/mongocamp-server'), '/api/mongocamp-server').url).pathname).toBe('/')
  })
})
