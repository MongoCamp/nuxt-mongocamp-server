import { Int32, Long, ObjectId } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { bucketNames, fileInformation, jsonMapParameter, uploadMetadata } from '../src/gridfs/files'

// the parts of mongocamp-server `BucketRoutes.scala` and `BucketFileRoutes.scala` without a database

describe('gridfs helpers', () => {
  it('names the buckets by their files collection', () => {
    expect(bucketNames(['a.files', 'a.chunks', 'b', 'my.bucket.files', 'files'])).toEqual(['a', 'my.bucket'])
  })

  it('writes a files document as FileInformation, a missing metadata is an empty map', () => {
    const id = new ObjectId()
    const info = fileInformation({ _id: id, filename: 'a.json', length: new Long(12), chunkSize: new Int32(261120), uploadDate: new Date('2024-01-02T03:04:05.123Z') })
    expect(info).toEqual({ _id: id.toHexString(), filename: 'a.json', length: 12, chunkSize: 261120, uploadDate: '2024-01-02T03:04:05.123Z', metadata: {} })
    // Int64 stays exact as raw JSON number
    expect(JSON.stringify(fileInformation({ _id: id, filename: 'b', length: 1, chunkSize: 1, uploadDate: new Date(0), metadata: { n: new Long(5), at: new Date(0) } }).metadata))
      .toBe('{"n":5,"at":"1970-01-01T00:00:00Z"}')
  })

  it('reads a JSON map of a query parameter, everything else is an empty map', () => {
    expect(jsonMapParameter('{"filename":{"$regex":"x"}}')).toEqual({ filename: { $regex: 'x' } })
    expect(jsonMapParameter(null)).toEqual({})
    expect(jsonMapParameter('')).toEqual({})
    expect(jsonMapParameter('[1]')).toEqual({})
    expect(jsonMapParameter('nonsense')).toEqual({})
  })

  it('converts the metadata of an upload like a document', () => {
    const metadata = uploadMetadata('{"id": {"$oid": "0123456789abcdef01234567"}, "n": 3}')
    expect(metadata.id).toBeInstanceOf(ObjectId)
    expect(metadata.n).toBeInstanceOf(Long)
    expect(uploadMetadata(undefined)).toEqual({})
  })
})
