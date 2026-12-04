import { createHash, randomBytes } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixtureBytes, samplePng } from './setup/seed'
import { call } from './setup/http'
import { apis, bearer, geodata, loginToken, request, target } from './setup/target'

// ported from mongocamp-server `tests/BucketSuite.scala`, `tests/FileSuite.scala` and the bucket part of `tests/OtherDatabaseSuite.scala`
// (one file, the tests change the bucket sample-files in their order)

const suffix = randomBytes(3).toString('hex')
const Sample = 'sample-files'
let adminToken: string
let userToken: string

beforeAll(async () => {
  adminToken = await loginToken()
  userToken = await loginToken(target().testUser)
})

const admin = () => apis({ accessToken: adminToken })
const bucketPath = (bucket: string, rest = '') => `/mongodb/buckets/${encodeURIComponent(bucket)}${rest}`
const sha = (bytes: Uint8Array) => createHash('sha512').update(bytes).digest('hex')

/** A multipart upload like the generated client: the part file before the part metaData. */
async function upload(bucket: string, bytes: Uint8Array, options: { name?: string, metaData?: string, fileName?: string, token?: string, metaFirst?: boolean } = {}) {
  const form = new FormData()
  const file = new Blob([bytes as BlobPart])
  if (options.metaFirst && options.metaData !== undefined) {
    form.append('metaData', options.metaData)
  }
  form.append('file', file, options.name ?? 'upload.bin')
  if (!options.metaFirst && options.metaData !== undefined) {
    form.append('metaData', options.metaData)
  }
  const query = options.fileName ? `?fileName=${encodeURIComponent(options.fileName)}` : ''
  const response = await request(bucketPath(bucket, `/files${query}`), { method: 'PUT', headers: bearer(options.token ?? adminToken), body: form })
  return { status: response.status, headers: response.headers, body: await response.json().catch(() => undefined) }
}

describe('buckets (BucketSuite)', () => {
  it('lists the buckets of the default database as admin and none as user without a bucket grant', async () => {
    expect(await admin().bucketApi.listBuckets()).toEqual(expect.arrayContaining([Sample]))
    expect(await apis({ accessToken: userToken }).bucketApi.listBuckets()).toEqual([])
  })

  it('gives count and size of a bucket', async () => {
    const info = await admin().bucketApi.getBucket({ bucketName: Sample })
    const length = fixtureBytes('accounts.json').length + fixtureBytes('geodata.json').length + fixtureBytes('users.json').length + samplePng.length
    expect(info.name).toBe(Sample)
    expect(info.files).toBe(4)
    expect(info.size).toBeGreaterThan(length)
    expect(info.size).toBeLessThan(length + 10_000)
    expect(info.avgObjectSize).toBeCloseTo(info.size / 4)
  })

  it('answers a bucket that does not exist with 404 (2.0.0, 1.x answered zeros)', async () => {
    for (const [method, path] of [['GET', ''], ['DELETE', ''], ['DELETE', '/clear']] as const) {
      expect((await call(adminToken, method, bucketPath(`missing-${suffix}`, path))).status, `${method} ${path}`).toBe(404)
    }
    const missingFile = await call(adminToken, 'DELETE', bucketPath(Sample, '/files/507f1f77bcf86cd799439011'))
    expect([missingFile.status, missingFile.body.msg]).toEqual([404, 'could not find document'])
  })

  it('clears and deletes a bucket', async () => {
    const name = `delete-files-${suffix}`
    expect((await upload(name, fixtureBytes('accounts.json'), { name: 'accounts.json', metaData: '{"test":"x"}' })).status).toBe(200)
    expect((await admin().bucketApi.getBucket({ bucketName: name })).files).toBe(1)
    expect((await admin().bucketApi.clearBucket({ bucketName: name })).value).toBe(true)
    expect((await admin().bucketApi.getBucket({ bucketName: name })).files).toBe(0)
    expect((await upload(name, fixtureBytes('accounts.json'), { name: 'accounts.json' })).status).toBe(200)
    expect((await admin().bucketApi.deleteBucket({ bucketName: name })).value).toBe(true)
    expect(await admin().bucketApi.listBuckets()).not.toContain(name)
    const collections = await admin().collectionApi.listCollections({})
    expect(collections.some(collection => collection.includes(name))).toBe(false)
  })

  it('stores the UTF-8 file name of the part and a quote sent as %22 (3.1.1)', async () => {
    const name = `utf8-names-${suffix}`
    for (const fileName of ['Übersicht.txt', 'Plan "B".txt']) {
      expect((await upload(name, new TextEncoder().encode('x'), { name: fileName })).status).toBe(200)
    }
    expect((await admin().fileApi.listFiles({ bucketName: name })).map(file => file.filename).sort()).toEqual(['Plan "B".txt', 'Übersicht.txt'])
    expect((await admin().bucketApi.deleteBucket({ bucketName: name })).value).toBe(true)
  })

  it.each([
    ['GET', ''],
    ['DELETE', ''],
    ['DELETE', '/clear'],
  ])('%s %s needs a bucket grant', async (method, path) => {
    const response = await call(userToken, method, bucketPath(Sample, path))
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-message')).toBe('user not authorized for bucket')
  })
})

describe('files (FileSuite)', () => {
  let fileId = ''
  const files = () => admin().fileApi
  const jsonFilter = JSON.stringify({ filename: { $regex: '(.*?).json' } })

  it('lists the files of a bucket in their order', async () => {
    expect((await files().listFiles({ bucketName: Sample })).map(file => file.filename)).toEqual(['accounts.json', 'geodata.json', 'users.json', 'mongocamp.png'])
    expect((await files().findFiles({ bucketName: Sample, mongoFindRequest: { filter: {}, sort: {}, projection: {} } })).map(file => file.filename))
      .toEqual(['accounts.json', 'geodata.json', 'users.json', 'mongocamp.png'])
  })

  it('pages the files with a filter (GET and POST)', async () => {
    for (const response of [
      await call(adminToken, 'GET', bucketPath(Sample, `/files?filter=${encodeURIComponent(jsonFilter)}&rowsPerPage=2&page=2`)),
      await call(adminToken, 'POST', bucketPath(Sample, '/files?rowsPerPage=2&page=2'), { filter: JSON.parse(jsonFilter), sort: {}, projection: {} }),
    ]) {
      expect(response.body.map((file: { filename: string }) => file.filename)).toEqual(['users.json'])
      expect(response.headers.get('x-pagination-rows-per-page')).toBe('2')
      expect(response.headers.get('x-pagination-current-page')).toBe('2')
      expect(response.headers.get('x-pagination-count-rows')).toBe('3')
      expect(response.headers.get('x-pagination-count-pages')).toBe('2')
    }
  })

  it('ignores a filter of the GET route that is no JSON map and sorts', async () => {
    const all = await call(adminToken, 'GET', bucketPath(Sample, '/files?filter=nonsense'))
    expect(all.body).toHaveLength(4)
    const sorted = await call(adminToken, 'GET', bucketPath(Sample, `/files?sort=${encodeURIComponent('{"filename":-1}')}`))
    expect(sorted.body[0].filename).toBe('users.json')
  })

  it('searches the files with a Lucene filter in the body (2.6.0)', async () => {
    const search = (body: unknown, query = '') => call(adminToken, 'POST', bucketPath(Sample, `/files/search${query}`), body)
    const names = (response: { body: Array<{ filename: string }> }) => response.body.map(file => file.filename)
    expect(names(await search({ filter: 'filename:*.json', sort: ['-filename'] }))).toEqual(['users.json', 'geodata.json', 'accounts.json'])
    expect(names(await search({ filter: 'filename:G*' }, '?filterCaseInsensitive=true'))).toEqual(['geodata.json'])
    const paged = await search({ filter: 'filename:*.json' }, '?rowsPerPage=2&page=2')
    expect([names(paged), paged.headers.get('x-pagination-count-rows')]).toEqual([['users.json'], '3'])
    // a long filter is no problem in the body
    const long = Array.from({ length: 400 }, (_, index) => `filename:missing_${index}`).join(' OR ')
    expect(names(await search({ filter: `${long} OR filename:users.json` }))).toEqual(['users.json'])
    expect((await admin().fileApi.searchFiles({ bucketName: Sample, searchRequest: { filter: 'filename:mongocamp.png' } })).map(file => file.filename)).toEqual(['mongocamp.png'])
    expect((await search({ filter: 'filename:(' })).status).toBe(400)
    expect((await search({ sort: 'filename' })).status).toBe(400)
  })

  it('uploads a file with metadata and a file name of the query', async () => {
    const response = await files().insertFile({ bucketName: Sample, file: new Blob([fixtureBytes('geodata.json') as BlobPart]), metaData: JSON.stringify({ originalFilePath: '/tmp/geodata.json' }), fileName: 'myFileName.txt' })
    expect(response.wasAcknowledged).toBe(true)
    expect(response.insertedIds).toHaveLength(1)
    fileId = response.insertedIds![0]!
    expect(fileId).toMatch(/^[0-9a-f]{24}$/)
  })

  it('gives the information of a file', async () => {
    const info = await files().getFileInformation({ bucketName: Sample, fileId })
    // the generated client names `_id` of the JSON `id`
    expect(info.id).toBe(fileId)
    expect(info.filename).toBe('myFileName.txt')
    expect(info.length).toBe(fixtureBytes('geodata.json').length)
    expect(info.chunkSize).toBe(255 * 1024)
    expect(info.uploadDate).toBeInstanceOf(Date)
    expect(info.metadata).toEqual({ originalFilePath: '/tmp/geodata.json' })
  })

  it('downloads the file byte by byte', async () => {
    const response = await request(bucketPath(Sample, `/files/${fileId}/file`), { headers: bearer(adminToken) })
    expect(response.status).toBe(200)
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(sha(bytes)).toBe(sha(fixtureBytes('geodata.json')))
    expect(response.headers.get('content-type')).toBe('text/plain')
    expect(response.headers.get('content-length')).toBe(String(bytes.length))
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="myFileName.txt"')
    expect(response.headers.get('cache-control')).toBe('max-age=7776000')
  })

  it('downloads an image inline', async () => {
    const png = (await files().listFiles({ bucketName: Sample, filter: JSON.stringify({ filename: 'mongocamp.png' }) }))[0]!
    const response = await request(bucketPath(Sample, `/files/${png.id}/file`), { headers: bearer(adminToken) })
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('content-disposition')).toBe('inline; filename="mongocamp.png"')
    expect(Buffer.from(await response.arrayBuffer()).equals(samplePng)).toBe(true)
  })

  it('downloads a file with a non-ASCII name (2.6.1: 2.6.0 answered 500, the raw name broke the header)', async () => {
    const bucket = `umlaut-${suffix}`
    for (const name of ['größe.png', 'die-burg-wa\u0308chst.png']) {
      const hochgeladen = await upload(bucket, samplePng, { fileName: name })
      expect(hochgeladen.status, name).toBe(200)
      const response = await request(bucketPath(bucket, `/files/${hochgeladen.body.insertedIds[0]}/file`), { headers: bearer(adminToken) })
      expect(response.status, name).toBe(200)
      expect(response.headers.get('content-disposition'), name).toBe(`inline; filename="${name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`)
      expect(Buffer.from(await response.arrayBuffer()).equals(samplePng), name).toBe(true)
    }
    expect((await call(adminToken, 'DELETE', bucketPath(bucket))).status).toBe(200)
  })

  it('updates the file name, the metadata and both', async () => {
    const update = (filename?: string, metadata?: Record<string, unknown>) =>
      files().updateFileInformation({ bucketName: Sample, fileId, updateFileInformationRequest: { filename, metadata } })
    expect(await update('myNewFileName.json')).toEqual({ wasAcknowledged: true, upsertedIds: [fileId], modifiedCount: 1, matchedCount: 1 })
    expect(await files().getFileInformation({ bucketName: Sample, fileId })).toMatchObject({ filename: 'myNewFileName.json', metadata: { originalFilePath: '/tmp/geodata.json' } })
    expect((await update(undefined, { new: 'value' })).modifiedCount).toBe(1)
    expect(await files().getFileInformation({ bucketName: Sample, fileId })).toMatchObject({ filename: 'myNewFileName.json', metadata: { new: 'value' } })
    const name = `${suffix}.json`
    expect((await update(name, { new: { crazy: 'value' } })).upsertedIds).toEqual([fileId])
    expect(await files().getFileInformation({ bucketName: Sample, fileId })).toMatchObject({ filename: name, metadata: { new: { crazy: 'value' } } })
  })

  it('deletes a file', async () => {
    const response = await files().deleteFile({ bucketName: Sample, fileId })
    expect(response).toEqual({ wasAcknowledged: true, deletedCount: 1 })
    expect((await files().listFiles({ bucketName: Sample })).length).toBe(4)
    const missing = await call(adminToken, 'GET', bucketPath(Sample, `/files/${fileId}`))
    expect([missing.status, missing.headers.get('x-error-message')]).toEqual([404, 'could not find document'])
    expect((await call(adminToken, 'GET', bucketPath(Sample, `/files/${fileId}/file`))).status).toBe(404)
  })

  it('answers an id that is no ObjectId with 400', async () => {
    expect((await call(adminToken, 'DELETE', bucketPath(Sample, '/files/not-an-object-id'))).status).toBe(400)
    expect((await call(adminToken, 'GET', bucketPath(Sample, '/files/not-an-object-id'))).status).toBe(400)
  })

  it.each([
    ['GET', '/files'],
    ['GET', `/files?filter=${encodeURIComponent('{"filename":"x"}')}&rowsPerPage=2&page=2`],
    ['POST', '/files', { filter: {}, sort: {}, projection: {} }],
    ['GET', '/files/0123456789abcdef01234567'],
    ['GET', '/files/0123456789abcdef01234567/file'],
    ['DELETE', '/files/0123456789abcdef01234567'],
    ['PATCH', '/files/0123456789abcdef01234567', { filename: 'x' }],
  ])('%s %s needs a bucket grant', async (method, path, body?) => {
    const response = await call(userToken, method, bucketPath(Sample, path), body)
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-message')).toBe('user not authorized for bucket')
  })

  it('needs a bucket grant for an upload', async () => {
    const response = await upload(Sample, fixtureBytes('geodata.json'), { token: userToken, metaData: '{}' })
    expect(response.status).toBe(403)
    expect(response.headers.get('x-error-message')).toBe('user not authorized for bucket')
  })
})

describe('uploads', () => {
  const bucket = `uploads-${suffix}`

  it('takes the name of the part, a metadata before the file and a file of many chunks', async () => {
    const big = randomBytes(600 * 1024)
    const response = await upload(bucket, big, { name: 'big.bin', metaData: '{"count": 3, "at": {"$date": "2024-01-02T03:04:05Z"}}', metaFirst: true })
    expect(response.status).toBe(200)
    const id = response.body.insertedIds[0]
    const info = (await call(adminToken, 'GET', bucketPath(bucket, `/files/${id}`))).body
    expect(info).toMatchObject({ filename: 'big.bin', length: big.length, metadata: { count: 3, at: '2024-01-02T03:04:05Z' } })
    const download = await request(bucketPath(bucket, `/files/${id}/file`), { headers: bearer(adminToken) })
    expect(sha(new Uint8Array(await download.arrayBuffer()))).toBe(sha(big))
    expect(download.headers.get('content-type')).toBe('application/octet-stream')
    // three chunks: the Scala server answered wasAcknowledged false here
    expect((await call(adminToken, 'DELETE', bucketPath(bucket, `/files/${id}`))).body).toEqual({ wasAcknowledged: true, deletedCount: 1 })
  })

  it('stores a metadata that is no JSON map as empty map', async () => {
    const response = await upload(bucket, Buffer.from('x'), { name: 'x.txt', metaData: 'no json' })
    const info = (await call(adminToken, 'GET', bucketPath(bucket, `/files/${response.body.insertedIds[0]}`))).body
    expect(info.metadata).toEqual({})
  })

  it('refuses a body without the part file or no multipart body with 400', async () => {
    const form = new FormData()
    form.append('metaData', '{}')
    const missing = await request(bucketPath(bucket, '/files'), { method: 'PUT', headers: bearer(adminToken), body: form })
    expect(missing.status).toBe(400)
    expect(missing.headers.get('x-error-code')).toBe('4001')
    expect((await call(adminToken, 'PUT', bucketPath(bucket, '/files'), { file: 'x' })).status).toBe(400)
    expect((await call(adminToken, 'DELETE', bucketPath(bucket))).body).toEqual({ value: true })
  })
})

describe('buckets of another database (OtherDatabaseSuite)', () => {
  const bucket = () => geodata(`phase10_${suffix}`)

  it('uploads, lists, downloads and deletes a file in a bucket of another database', async () => {
    const bytes = fixtureBytes('geodata.json')
    const response = await upload(bucket(), bytes, { name: 'x.json', fileName: 'geo.json', metaData: '{"a":"b"}' })
    expect(response.status).toBe(200)
    const id = response.body.insertedIds[0]
    const list = (await call(adminToken, 'GET', bucketPath(bucket(), '/files'))).body
    expect(list.map((file: { filename: string, metadata: unknown }) => [file.filename, file.metadata])).toEqual([['geo.json', { a: 'b' }]])
    const download = await request(bucketPath(bucket(), `/files/${id}/file`), { headers: bearer(adminToken) })
    expect((await download.arrayBuffer()).byteLength).toBe(bytes.length)
    expect((await call(adminToken, 'GET', bucketPath(bucket()))).body.files).toBe(1)
    expect((await call(adminToken, 'GET', '/mongodb/buckets')).body).not.toContain(`phase10_${suffix}`)
    expect((await call(adminToken, 'DELETE', bucketPath(bucket(), `/files/${id}`))).body.deletedCount).toBe(1)
    expect((await call(adminToken, 'DELETE', bucketPath(bucket(), '/clear'))).body).toEqual({ value: true })
    expect((await call(adminToken, 'DELETE', bucketPath(bucket()))).body).toEqual({ value: true })
    expect((await call(adminToken, 'GET', bucketPath(geodata(`missing_${suffix}`)))).status).toBe(404)
    expect((await call(userToken, 'GET', bucketPath(bucket()))).status).toBe(403)
  })
})
