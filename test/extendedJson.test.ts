import { Binary, BSONRegExp, Decimal128, ObjectId } from 'bson'
import { describe, expect, it } from 'vitest'
import { documentId, fromExtendedJson, toExtendedJson } from '../src/runtime/utils/extendedJson'

// a document as the server writes it in the relaxed default (2.0.0)
const relaxed = {
  _id: { $oid: '507f1f77bcf86cd799439011' },
  int: 5,
  long: { $numberLong: '9007199254740993' },
  double: 1.5,
  decimal: { $numberDecimal: '10.25' },
  when: { $date: '2024-06-15T12:00:00Z' },
  text: 'plain',
  asText: { $string: '2024-06-15T12:00:00Z' },
  uuid: { $binary: { base64: 'EjRWeJASNFZ4kBI0VniQEg==', subType: '04' } },
  re: { $regularExpression: { pattern: '^a', options: 'i' } },
  nested: { list: [{ $date: '2024-06-17T00:00:00Z' }, { $string: '2024-06-17T00:00:00Z' }] },
}

describe('Extended JSON helpers', () => {
  it('reads a document with typed values', () => {
    const document = fromExtendedJson<{ [key: string]: unknown, decimal: Decimal128, nested: { list: unknown[] } }>(relaxed)
    expect(document._id).toBeInstanceOf(ObjectId)
    expect(document.int).toBe(5)
    expect(document.long).toBe(9007199254740993n)
    expect(document.double).toBe(1.5)
    expect(document.decimal).toBeInstanceOf(Decimal128)
    expect(document.decimal.toString()).toBe('10.25')
    expect(document.when).toEqual(new Date('2024-06-15T12:00:00Z'))
    expect(document.asText).toBe('2024-06-15T12:00:00Z')
    expect(document.uuid).toBeInstanceOf(Binary)
    expect(document.re).toBeInstanceOf(BSONRegExp)
    expect(document.nested.list).toEqual([new Date('2024-06-17T00:00:00Z'), '2024-06-17T00:00:00Z'])
  })

  it('writes typed values back as the server reads them', () => {
    const written = toExtendedJson(fromExtendedJson(relaxed))
    expect(written._id).toEqual({ $oid: '507f1f77bcf86cd799439011' })
    expect(written.long).toEqual({ $numberLong: '9007199254740993' })
    expect(written.decimal).toEqual({ $numberDecimal: '10.25' })
    expect(written.when).toEqual({ $date: '2024-06-15T12:00:00Z' })
    // a text that looks like a date keeps its marker, a date inside $date does not get one
    expect(written.asText).toEqual({ $string: '2024-06-15T12:00:00Z' })
    expect(written.nested).toEqual({ list: [{ $date: '2024-06-17T00:00:00Z' }, { $string: '2024-06-17T00:00:00Z' }] })
    expect(written.text).toBe('plain')
    expect(written.int).toBe(5)
  })

  it('gives the id of a document or an id as text', () => {
    expect(documentId(relaxed)).toBe('507f1f77bcf86cd799439011')
    expect(documentId(fromExtendedJson(relaxed))).toBe('507f1f77bcf86cd799439011')
    expect(documentId({ _id: 'doc-a' })).toBe('doc-a')
    expect(documentId({ _id: 42 })).toBe('42')
    expect(documentId({ $numberLong: '9007199254740993' })).toBe('9007199254740993')
    expect(documentId({ _id: { $string: '2024-06-15T12:00:00Z' } })).toBe('2024-06-15T12:00:00Z')
    expect(documentId(new ObjectId('507f1f77bcf86cd799439011'))).toBe('507f1f77bcf86cd799439011')
  })
})
