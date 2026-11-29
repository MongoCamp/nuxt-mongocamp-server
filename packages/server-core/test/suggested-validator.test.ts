import { describe, expect, it } from 'vitest'
import type { SchemaAnalysis, SchemaAnalysisField } from '../src/collections/schema'
import { mongoJsonSchemaOf } from '../src/collections/schema'

// 2.3.0 (plan 03 phase 10): a $jsonSchema validator from the analysis of a collection

function field(name: string, types: Array<[string, number]>, count: number, subFields: SchemaAnalysisField[] = [], fullName = name): SchemaAnalysisField {
  return { name, fullName, fieldTypes: types.map(([fieldType, typeCount]) => ({ fieldType, count: typeCount, percentageOfParent: 0 })), count, percentageOfParent: 0, subFields }
}

/** The analysis of two documents (as analyzeSchema answers it): mixed numbers, a nullable price, nested objects, arrays of mixed items. */
const analysis: SchemaAnalysis = {
  count: 2,
  sample: 2,
  percentageOfAnalysed: 1,
  fields: [
    field('_id', [['objectId', 2]], 2),
    field('addr', [['object', 2]], 2, [field('geo', [['object', 1]], 1, [field('lat', [['int', 1]], 1)]), field('zip', [['string', 2]], 2)]),
    field('at', [['date', 2]], 2),
    field('d', [['decimal', 1]], 1),
    field('items', [['array', 2]], 2, [field('[array element]', [['int', 1], ['object', 2]], 3, [field('n', [['int', 1]], 1), field('sku', [['string', 2]], 2)])]),
    field('name', [['string', 2]], 2),
    field('price', [['double', 1], ['null', 1]], 2),
    field('qty', [['int', 1], ['long', 1]], 2),
    field('tags', [['array', 2]], 2, [field('[array element]', [['string', 1]], 1)]),
  ],
}

describe('suggested validator', () => {
  it('describes the types, nested objects, array items and the fields that are in every object', () => {
    expect(mongoJsonSchemaOf(analysis)).toEqual({
      validator: {
        $jsonSchema: {
          bsonType: 'object',
          properties: {
            _id: { bsonType: 'objectId' },
            addr: { bsonType: 'object', properties: { geo: { bsonType: 'object', properties: { lat: { bsonType: ['int', 'long'] } }, required: ['lat'] }, zip: { bsonType: 'string' } }, required: ['zip'] },
            at: { bsonType: 'date' },
            d: { bsonType: 'decimal' },
            // the share of an item field counts the object items only: sku is in both objects
            items: { bsonType: 'array', items: { bsonType: ['int', 'long', 'object'], properties: { n: { bsonType: ['int', 'long'] }, sku: { bsonType: 'string' } }, required: ['sku'] } },
            name: { bsonType: 'string' },
            price: { bsonType: ['double', 'null'] },
            qty: { bsonType: ['int', 'long'] },
            tags: { bsonType: 'array', items: { bsonType: 'string' } },
          },
          required: ['_id', 'addr', 'at', 'items', 'name', 'price', 'qty', 'tags'],
        },
      },
      count: 2,
      sample: 2,
      warnings: [],
    })
  })

  it('requires the fields of a lower share with a lower threshold', () => {
    const { $jsonSchema } = mongoJsonSchemaOf(analysis, { requiredThreshold: 0.5 }).validator
    expect($jsonSchema.required).toContain('d')
    expect(((($jsonSchema.properties as Record<string, Record<string, unknown>>).items!.items) as Record<string, unknown>).required).toEqual(['n', 'sku'])
  })

  it('warns about a sample, unknown types and objects without analysed fields', () => {
    const result = mongoJsonSchemaOf({
      count: 5000,
      sample: 1000,
      percentageOfAnalysed: 0.2,
      fields: [field('deep', [['object', 1000]], 1000, [], 'deep'), field('odd', [['symbol', 1000]], 1000)],
    }, { depth: 1 })
    expect(result.validator.$jsonSchema.properties).toEqual({ deep: { bsonType: 'object' }, odd: {} })
    expect(result.warnings).toEqual([
      'made of a sample of 1000 of 5000 documents, values that are not in the sample are refused',
      'types without validator form are not checked: symbol',
      'objects without analysed fields (empty, or deeper than depth 1) are not checked inside: deep',
    ])
  })
})
