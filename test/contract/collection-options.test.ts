import { randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { bearer, geodata, isInProcess, loginToken, request, target, withDatabase } from './setup/target'

// ported from mongocamp-server `tests/CollectionOptionsSuite.scala`

const suffix = randomBytes(3).toString('hex')
const validatorBody = '{"validator": {"$jsonSchema": {"bsonType": "object", "required": ["name"], "properties": {"name": {"bsonType": "string"}}}}, "validationLevel": "strict", "validationAction": "error"}'

let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

const create = (name: string, body?: string, token = adminToken) => request(`/mongodb/collections/${encodeURIComponent(name)}`, {
  method: 'PUT',
  headers: { ...bearer(token), ...(body ? { 'content-type': 'application/json' } : {}) },
  body,
})
const options = async (name: string, token = adminToken) => {
  const response = await request(`/mongodb/collections/${encodeURIComponent(name)}/options`, { headers: bearer(token) })
  return { status: response.status, body: response.status === 200 ? await response.json() as Record<string, unknown> : undefined }
}
const modify = (name: string, body: string, token = adminToken) => request(`/mongodb/collections/${encodeURIComponent(name)}/options`, {
  method: 'PATCH',
  headers: { ...bearer(token), 'content-type': 'application/json' },
  body,
})
const insert = (name: string, path: string, body: unknown) => request(`/mongodb/collections/${encodeURIComponent(name)}/documents${path}`, {
  method: 'PUT',
  headers: { ...bearer(adminToken), 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
const names = async () => (await (await request('/mongodb/collections', { headers: bearer(adminToken) })).json()) as string[]

describe.runIf(isInProcess())('collection options', () => {
  const plain = `optionsPlain_${suffix}`
  const capped = `optionsCapped_${suffix}`
  const validated = `optionsValidated_${suffix}`

  it('creates a collection without a body, with all options null except capped', async () => {
    const response = await create(plain)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ name: plain })
    expect(await names()).toContain(plain)
    expect((await options(plain)).body).toEqual({
      capped: false,
      sizeInBytes: null,
      maxDocuments: null,
      validator: null,
      validationLevel: null,
      validationAction: null,
      collation: null,
    })
  })

  it('answers an existing collection with a conflict', async () => {
    const response = await create(plain)
    expect(response.status).toBe(409)
    expect(response.headers.get('x-error-code')).toBe('4091')
  })

  it('keeps the options of a capped collection and the newest documents', async () => {
    expect((await create(capped, '{"capped": true, "sizeInBytes": 4096, "maxDocuments": 5}')).status).toBe(200)
    expect((await options(capped)).body).toMatchObject({ capped: true, sizeInBytes: 4096, maxDocuments: 5 })
    await insert(capped, '/many/insert', Array.from({ length: 8 }, (_, i) => ({ n: i + 1 })))
    expect(await withDatabase(db => db.collection(capped).countDocuments())).toBe(5)
  })

  it('keeps a validator that refuses documents', async () => {
    expect((await create(validated, validatorBody)).status).toBe(200)
    const read = (await options(validated)).body!
    expect(read).toMatchObject({ validationLevel: 'strict', validationAction: 'error' })
    expect((read.validator as Record<string, unknown>).$jsonSchema).toBeTruthy()
    expect((await insert(validated, '', { name: 'fine' })).status).toBe(200)
    // a number where the schema wants a text: the details of the database name the value, they must not be in the answer
    for (const [path, body] of [['', { name: 987654321 }], ['/many/insert', [{ name: 987654321 }]]] as const) {
      const refused = await insert(validated, path, body)
      expect(refused.status).toBe(400)
      expect(refused.headers.get('x-error-message') ?? '').not.toContain('987654321')
    }
    expect(await withDatabase(db => db.collection(validated).countDocuments())).toBe(1)
  })

  it('changes the validation', async () => {
    const warn = await modify(validated, '{"validationAction": "warn"}')
    expect(warn.status).toBe(200)
    expect((await warn.json() as Record<string, unknown>).validationAction).toBe('warn')
    // the warning goes to the log of the database, the document is stored
    expect((await insert(validated, '', { name: 5 })).status).toBe(200)
    const off = await (await modify(validated, '{"validationLevel": "off"}')).json() as Record<string, unknown>
    expect(off.validationLevel).toBe('off')
    expect(off.validator).toBeTruthy()
  })

  it('refuses what cannot be changed and what does not fit with 400 / 4009', async () => {
    for (const body of ['{"capped": true}', '{"collation": {"locale": "en"}}', '{}']) {
      const response = await modify(validated, body)
      expect(response.status, body).toBe(400)
      expect(response.headers.get('x-error-code'), body).toBe('4009')
    }
    for (const body of ['{"capped": true}', '{"sizeInBytes": 100}', '{"validationLevel": "hard"}', '{"collation": {"locale": " "}}']) {
      expect((await create(`optionsBad_${suffix}`, body)).status, body).toBe(400)
    }
    expect(await names()).not.toContain(`optionsBad_${suffix}`)
  })

  it('refuses a name that is not allowed with 400 / 4007', async () => {
    for (const name of ['system.optionsX', 'options$X', 'a'.repeat(121)]) {
      const response = await create(name)
      expect(response.status, name).toBe(400)
      expect(response.headers.get('x-error-code'), name).toBe('4007')
    }
  })

  it('answers the options of a collection that does not exist with 404', async () => {
    expect((await options('optionsNotThere')).status).toBe(404)
    expect((await modify('optionsNotThere', '{"validationLevel": "off"}')).status).toBe(404)
  })

  it('creates and reads a collection of another database with its full name', async () => {
    const other = geodata(`optionsOther_${suffix}`)
    expect((await create(other, validatorBody)).status).toBe(200)
    expect((await options(other)).body?.validator).toBeTruthy()
    expect((await create(other)).status).toBe(409)
    await request(`/mongodb/collections/${encodeURIComponent(other)}`, { method: 'DELETE', headers: bearer(adminToken) })
  })

  it('needs the administrate grant to create and change, the read grant to look', async () => {
    expect((await create('test', undefined, userToken)).status).toBe(409)
    expect((await create(`optionsDenied_${suffix}`, undefined, userToken)).status).toBe(401)
    expect((await options('accounts', userToken)).status).toBe(200)
    expect((await options('pokemon', userToken)).status).toBe(401)
    expect((await modify('accounts', '{"validationLevel": "off"}', userToken)).status).toBe(401)
  })

  it('cleans up', async () => {
    for (const name of [plain, capped, validated]) {
      await request(`/mongodb/collections/${name}`, { method: 'DELETE', headers: bearer(adminToken) })
    }
  })
})
