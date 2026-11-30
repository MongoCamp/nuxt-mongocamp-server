import { Binary, Decimal128, Long, ObjectId } from 'bson'
import { describe, expect, it } from 'vitest'
import { reduceBson, reviveBson } from '../src/runtime/utils/bsonPayload'

describe('BSON values in the payload of server side rendering (2.5.0)', () => {
  it('travel as Extended JSON and come back as the same values', () => {
    const id = new ObjectId()
    for (const value of [id, Decimal128.fromString('12.50'), Long.fromString('9007199254740993'), new Binary(new Uint8Array([1, 2, 3]))]) {
      const reduced = reduceBson(value)
      expect(JSON.parse(JSON.stringify(reduced))).toEqual(reduced)
      const revived = reviveBson(JSON.parse(JSON.stringify(reduced)))
      expect(revived).toEqual(value)
      expect(revived).toBeInstanceOf(value.constructor)
    }
    expect(reduceBson(id)).toEqual({ $oid: id.toHexString() })
  })

  it('leave every other value to the other reducers', () => {
    for (const value of [1, 'x', null, new Date(), { _id: 'a' }, [1]]) {
      expect(reduceBson(value)).toBe(false)
    }
  })
})
