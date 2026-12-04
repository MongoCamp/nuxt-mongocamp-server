import { ObjectId } from 'bson'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { addMongocampMiddleware, Configuration, createMongocampApis, isMongocampError, MongocampRequestError, ResponseError } from '../src/runtime/client'

// 3.0.0 (plan 12 phase 11): the generated clients throw one error type, which is also a ResponseError (old catch code keeps working)

function answering(status: number, body: unknown) {
  const fetchApi = async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  return createMongocampApis(new Configuration({ basePath: 'http://test', fetchApi }))
}

async function caught(call: () => Promise<unknown>): Promise<unknown> {
  try {
    await call()
  }
  catch (error) {
    return error
  }
  throw new Error('no error')
}

describe('MongocampRequestError', () => {
  it('is caught as MongocampRequestError and as ResponseError; both narrow', async () => {
    const error = await caught(() => answering(400, { msg: 'not valid', code: 4001, issues: [{ path: 'qty', message: 'too small' }] }).documentApi.insert({ collectionName: 'orders', requestBody: { qty: 0 } }))
    expect(error).toBeInstanceOf(MongocampRequestError)
    expect(error).toBeInstanceOf(ResponseError)
    if (isMongocampError(error)) {
      expectTypeOf(error).toEqualTypeOf<MongocampRequestError>()
      expect(error).toMatchObject({ status: 400, message: 'not valid', code: 4001, issues: [{ path: 'qty', message: 'too small' }], isConflict: false })
    }
    if (error instanceof ResponseError) {
      expectTypeOf(error.response).toEqualTypeOf<Response>()
      expect(error.response.status).toBe(400)
      // the body can still be read by old code
      expect(await error.response.json()).toMatchObject({ msg: 'not valid' })
    }
  })

  it('marks a version conflict and decodes the stored document', async () => {
    const id = new ObjectId()
    const error = await caught(() => answering(409, { msg: 'outdated', code: 4092, current: { _id: { $oid: id.toHexString() }, qty: 2 } }).documentApi.update({ collectionName: 'orders', documentId: id.toHexString(), requestBody: { qty: 3 } }))
    expect(isMongocampError(error) && error.isConflict).toBe(true)
    expect((error as MongocampRequestError).current?._id).toEqual(id)
  })

  it('wraps a network failure without a status', async () => {
    const apis = createMongocampApis(new Configuration({ basePath: 'http://test', fetchApi: async () => {
      throw new TypeError('offline')
    } }))
    const error = await MongocampRequestError.from(await caught(() => apis.systemApi.version()))
    expect(error.status).toBeUndefined()
    expect(error.response.type).toBe('error')
  })
})

describe('middleware of createMongocampApis (3.1.0)', () => {
  // a post middleware that turns a 401 into a 403 (as nuxt-ui-mongocamp does): it must run before the error conversion
  const rewrite401 = { post: async ({ response }: { response: Response }) => response.status === 401 ? new Response(response.body, { status: 403, headers: response.headers }) : response }
  const fetchApi = async () => new Response(JSON.stringify({ msg: 'no token' }), { status: 401, headers: { 'content-type': 'application/json' } })

  it('applies the middleware option to every API, before the error conversion', async () => {
    const apis = createMongocampApis(new Configuration({ basePath: 'http://test', fetchApi }), { middleware: [rewrite401] })
    for (const call of [() => apis.adminApi.listUsers({}), () => apis.systemApi.version(), () => apis.documentApi.listDocuments({ collectionName: 'c' })]) {
      expect(await caught(call)).toMatchObject({ status: 403 })
    }
  })

  it('addMongocampMiddleware adds to every API and removes again', async () => {
    const apis = createMongocampApis(new Configuration({ basePath: 'http://test', fetchApi }))
    const remove = addMongocampMiddleware(apis.adminApi, rewrite401)
    expect(await caught(() => apis.systemApi.version())).toMatchObject({ status: 403 })
    expect(await caught(() => apis.authApi.userProfile())).toMatchObject({ status: 403 })
    remove()
    expect(await caught(() => apis.systemApi.version())).toMatchObject({ status: 401 })
    expect(() => addMongocampMiddleware({} as never, rewrite401)).toThrow(/createMongocampApis/)
  })
})
