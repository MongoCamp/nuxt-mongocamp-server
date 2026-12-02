import { randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { collections, defineMongocampCollection } from '@sfxcode/mongocamp-server-core'
import { adminCredentials } from './setup/seed'
import type { ExtraServer } from './setup/target'
import { apis, bearer, isInProcess, loginToken, startExtraServer, withDatabase } from './setup/target'

// 2.3.0 (plan 04 phase 8): versioned writes — a change based on an outdated version answers 409 with the stored document

describe.runIf(isInProcess())('behaviour versioned', () => {
  const suffix = randomBytes(3).toString('hex')
  const counted = `versioned_counter_${suffix}`
  const stamped = `versioned_stamp_${suffix}`
  const strict = `versioned_required_${suffix}`
  let server: ExtraServer
  let token: string

  const call = (method: string, path: string, body?: unknown) => fetch(`${server.baseUrl}${path}`, {
    method,
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const documents = (collection: string) => `/mongodb/collections/${collection}/documents`
  const read = async (collection: string, id: string) => (await call('GET', `${documents(collection)}/${id}`)).json()
  const insert = async (collection: string, document: Record<string, unknown>) => (await (await call('PUT', documents(collection), document)).json()).insertedIds[0] as string

  beforeAll(async () => {
    server = await startExtraServer({}, { featureSwitches: false })
    const schema = z.object({ _id: z.instanceof(ObjectId).optional(), text: z.string(), n: z.int().optional() })
    await server.core.use(collections([
      defineMongocampCollection({ name: counted, schema, versioned: true, softDelete: true }),
      defineMongocampCollection({ name: stamped, schema, timestamps: { updatedAt: 'meta.updated', createdAt: 'meta.created' }, versioned: { mode: 'timestamp' } }),
      defineMongocampCollection({ name: strict, schema, versioned: { required: true } }),
    ]))
    token = await loginToken(adminCredentials, server.baseUrl)
  })

  afterAll(async () => {
    await withDatabase(async (db) => {
      for (const name of [counted, stamped, strict]) {
        await db.collection(name).drop().catch(() => false)
      }
    })
    await server?.close()
  })

  it('starts with version 0, ignoring a version the client sends', async () => {
    const id = await insert(counted, { text: 'a', _v: 41 })
    expect(await read(counted, id)).toMatchObject({ text: 'a', _v: 0 })
  })

  it('answers 409 with the stored document to the second of two changes based on the same version', async () => {
    const id = await insert(counted, { text: 'b' })
    const first = await read(counted, id)
    const second = await read(counted, id)
    expect((await call('PATCH', `${documents(counted)}/${id}/partial`, { text: 'first', _v: first._v })).status).toBe(200)
    const conflict = await call('PATCH', `${documents(counted)}/${id}/partial`, { text: 'second', _v: second._v })
    expect(conflict.status).toBe(409)
    const body = await conflict.json()
    expect(body).toMatchObject({ code: 4092, current: { text: 'first', _v: 1 } })
    // with the version of the stored document the change goes through
    expect((await call('PATCH', `${documents(counted)}/${id}/partial`, { text: 'second', _v: body.current._v })).status).toBe(200)
    expect(await read(counted, id)).toMatchObject({ text: 'second', _v: 2 })
  })

  it('answers the stored document of a conflict in the Extended JSON mode of the request (2.6.0)', async () => {
    const id = await insert(counted, { text: 'm' })
    expect((await call('PATCH', `${documents(counted)}/${id}/partial`, { text: 'm1', _v: 0 })).status).toBe(200)
    const canonical = await call('PATCH', `${documents(counted)}/${id}/partial?extendedJson=canonical`, { text: 'm2', _v: 0 })
    expect(canonical.status).toBe(409)
    const { current } = await canonical.json()
    expect(current.text).toBe('m1')
    expect(current._v).toEqual({ $numberInt: '1' })
    expect(current._id).toEqual({ $oid: id })
    const relaxed = await (await call('PATCH', `${documents(counted)}/${id}/partial`, { text: 'm2', _v: 0 })).json()
    expect(relaxed.current._v).toBe(1)
  })

  it('asks for the mode of the conflict through the generated client, update and partial update (2.8.0)', async () => {
    const id = await insert(counted, { text: 'g' })
    expect((await call('PATCH', `${documents(counted)}/${id}/partial`, { text: 'g1', _v: 0 })).status).toBe(200)
    const { documentApi } = apis({ accessToken: token }, server.baseUrl)
    const conflictOf = async (write: () => Promise<unknown>) => {
      const error = await write().then(() => undefined, (failure: { response?: Response }) => failure)
      expect(error?.response?.status).toBe(409)
      return (JSON.parse(await error!.response!.text()) as { current: Record<string, unknown> }).current
    }
    const partial = await conflictOf(() => documentApi.updateDocumentPartial({ collectionName: counted, documentId: id, requestBody: { text: 'g2', _v: 0 }, extendedJson: 'canonical' }))
    expect(partial._v).toEqual({ $numberInt: '1' })
    const replace = await conflictOf(() => documentApi.update({ collectionName: counted, documentId: id, requestBody: { text: 'g2', _v: 0 }, extendedJson: 'canonical' }))
    expect(replace._v).toEqual({ $numberInt: '1' })
    const plain = await conflictOf(() => documentApi.update({ collectionName: counted, documentId: id, requestBody: { text: 'g2', _v: 0 }, extendedJson: 'plain' }))
    expect([plain._v, plain._id]).toEqual([1, id])
    expect((await conflictOf(() => documentApi.update({ collectionName: counted, documentId: id, requestBody: { text: 'g2', _v: 0 } })))._v).toBe(1)
  })

  it('checks a replace against the version and counts it up', async () => {
    const id = await insert(counted, { text: 'c' })
    expect((await call('PATCH', `${documents(counted)}/${id}`, { text: 'c1', _v: 0 })).status).toBe(200)
    expect(await read(counted, id)).toMatchObject({ text: 'c1', _v: 1 })
    expect((await call('PATCH', `${documents(counted)}/${id}`, { text: 'c2', _v: 0 })).status).toBe(409)
    // without version: last write wins, still counted
    expect((await call('PATCH', `${documents(counted)}/${id}`, { text: 'c3' })).status).toBe(200)
    expect(await read(counted, id)).toMatchObject({ text: 'c3', _v: 2 })
  })

  it('tells a missing document (404) from an outdated version (409), counts updateMany, soft delete and restore', async () => {
    expect((await call('PATCH', `${documents(counted)}/${new ObjectId().toHexString()}/partial`, { text: 'x', _v: 0 })).status).toBe(404)
    const id = await insert(counted, { text: 'd', n: 1 })
    await call('PATCH', `${documents(counted)}/many/update`, { filter: { n: 1 }, document: { text: 'd1' } })
    expect((await read(counted, id))._v).toBe(1)
    await call('DELETE', `${documents(counted)}/${id}`)
    await call('POST', `${documents(counted)}/${id}/restore`)
    expect(await read(counted, id)).toMatchObject({ text: 'd1', _v: 3 })
  })

  it('uses the change time as version in timestamp mode', async () => {
    const id = await insert(stamped, { text: 'e' })
    const seen = await read(stamped, id)
    await new Promise(resolve => setTimeout(resolve, 5))
    expect((await call('PATCH', `${documents(stamped)}/${id}/partial`, { text: 'e1', meta: { updated: seen.meta.updated } })).status).toBe(200)
    const conflict = await call('PATCH', `${documents(stamped)}/${id}/partial`, { text: 'e2', meta: { updated: seen.meta.updated } })
    expect(conflict.status).toBe(409)
    const { current } = await conflict.json()
    expect(current.text).toBe('e1')
    expect((await call('PATCH', `${documents(stamped)}/${id}/partial`, { text: 'e2', meta: { updated: current.meta.updated } })).status).toBe(200)
    expect(await read(stamped, id)).not.toHaveProperty('_v')
  })

  it('refuses a change without version with 428 when the version is required', async () => {
    const id = await insert(strict, { text: 'f' })
    const response = await call('PATCH', `${documents(strict)}/${id}/partial`, { text: 'f1' })
    expect(response.status).toBe(428)
    expect(response.headers.get('x-error-message')).toBe('send the version (_v) of the document you changed')
    expect((await call('PATCH', `${documents(strict)}/${id}/partial`, { text: 'f1', _v: 0 })).status).toBe(200)
  })
})
