import * as v from 'valibot'
import { describe, expect, it } from 'vitest'
import { defineMongocampCollection } from '../src/collections/declarations'
import { toMongoJsonSchema, validatorOf } from '../src/collections/mongo-jsonschema'
import { orderSchemas } from './fixtures/order-schemas'

// 2.3.0 (plan 03 phase 8): the $jsonSchema validator of MongoDB from the Standard JSON Schema of a declaration

describe('validator of a declaration', () => {
  it('converts a Zod schema, with ObjectId and date marked and _id allowed', () => {
    const result = validatorOf(defineMongocampCollection({ name: 'orders', schema: orderSchemas.zod }))
    expect(result.warnings).toEqual([])
    expect(result.jsonSchema).toMatchInlineSnapshot(`
      {
        "additionalProperties": false,
        "bsonType": "object",
        "properties": {
          "_id": {
            "bsonType": "objectId",
          },
          "address": {
            "additionalProperties": false,
            "bsonType": "object",
            "properties": {
              "zip": {
                "bsonType": "string",
                "pattern": "^\\d{5}$",
              },
            },
            "required": [
              "zip",
            ],
          },
          "createdAt": {
            "bsonType": "date",
          },
          "customer": {
            "bsonType": "string",
            "minLength": 1,
          },
          "items": {
            "bsonType": "array",
            "items": {
              "additionalProperties": false,
              "bsonType": "object",
              "properties": {
                "n": {
                  "bsonType": [
                    "int",
                    "long",
                    "double",
                  ],
                  "maximum": 9007199254740991,
                  "minimum": -9007199254740991,
                  "multipleOf": 1,
                },
                "sku": {
                  "bsonType": "string",
                },
              },
              "required": [
                "sku",
                "n",
              ],
            },
          },
          "kind": {
            "bsonType": "string",
            "enum": [
              "order",
            ],
          },
          "note": {
            "bsonType": [
              "string",
              "null",
            ],
          },
          "price": {
            "bsonType": [
              "double",
              "int",
              "long",
              "decimal",
            ],
            "exclusiveMinimum": true,
            "minimum": 0,
          },
          "qty": {
            "bsonType": [
              "int",
              "long",
              "double",
            ],
            "maximum": 9007199254740991,
            "minimum": 1,
            "multipleOf": 1,
          },
          "ref": {
            "bsonType": [
              "string",
              "double",
              "int",
              "long",
              "decimal",
            ],
          },
          "status": {
            "bsonType": "string",
            "enum": [
              "open",
              "done",
            ],
          },
          "tags": {
            "bsonType": "array",
            "items": {
              "bsonType": "string",
            },
          },
        },
        "required": [
          "customer",
          "qty",
          "price",
          "status",
          "createdAt",
          "items",
          "note",
          "kind",
          "ref",
        ],
      }
    `)
  })

  it('converts an ArkType schema', () => {
    const result = validatorOf(defineMongocampCollection({ name: 'orders', schema: orderSchemas.arktype }))
    expect(result.warnings).toEqual([])
    expect(result.jsonSchema).toMatchInlineSnapshot(`
      {
        "bsonType": "object",
        "properties": {
          "_id": {
            "bsonType": "objectId",
          },
          "address": {
            "bsonType": "object",
            "properties": {
              "zip": {
                "bsonType": "string",
                "pattern": "^\\d{5}$",
              },
            },
            "required": [
              "zip",
            ],
          },
          "createdAt": {
            "bsonType": "date",
          },
          "customer": {
            "bsonType": "string",
            "minLength": 1,
          },
          "items": {
            "bsonType": "array",
            "items": {
              "bsonType": "object",
              "properties": {
                "n": {
                  "bsonType": [
                    "int",
                    "long",
                    "double",
                  ],
                  "multipleOf": 1,
                },
                "sku": {
                  "bsonType": "string",
                },
              },
              "required": [
                "n",
                "sku",
              ],
            },
          },
          "kind": {
            "enum": [
              "order",
            ],
          },
          "note": {
            "anyOf": [
              {
                "bsonType": "string",
              },
              {
                "bsonType": "null",
              },
            ],
          },
          "price": {
            "bsonType": [
              "double",
              "int",
              "long",
              "decimal",
            ],
            "exclusiveMinimum": true,
            "minimum": 0,
          },
          "qty": {
            "bsonType": [
              "int",
              "long",
              "double",
            ],
            "minimum": 1,
            "multipleOf": 1,
          },
          "ref": {
            "anyOf": [
              {
                "bsonType": [
                  "double",
                  "int",
                  "long",
                  "decimal",
                ],
              },
              {
                "bsonType": "string",
              },
            ],
          },
          "status": {
            "enum": [
              "done",
              "open",
            ],
          },
          "tags": {
            "bsonType": "array",
            "items": {
              "bsonType": "string",
            },
          },
        },
        "required": [
          "createdAt",
          "customer",
          "items",
          "kind",
          "note",
          "price",
          "qty",
          "ref",
          "status",
        ],
      }
    `)
  })

  it('gives no validator for a schema without JSON Schema export, with a warning', () => {
    const result = validatorOf(defineMongocampCollection({ name: 'orders', schema: v.object({ customer: v.string() }) }))
    expect(result.jsonSchema).toBeUndefined()
    expect(result.warnings).toEqual([expect.stringContaining('valibot) has no JSON Schema export')])
  })

  it('uses the validator of the declaration, with or without $jsonSchema key', () => {
    const jsonSchema = { bsonType: 'object', required: ['customer'] }
    const schema = v.object({ customer: v.string() })
    expect(validatorOf(defineMongocampCollection({ name: 'orders', schema, validator: { $jsonSchema: jsonSchema } }))).toEqual({ jsonSchema, warnings: [] })
    expect(validatorOf(defineMongocampCollection({ name: 'orders', schema, validator: jsonSchema })).jsonSchema).toBe(jsonSchema)
  })

  it('gives no validator when the library throws, with a warning', () => {
    const throwing = {
      '~standard': {
        version: 1 as const,
        vendor: 'custom',
        validate: (value: unknown) => ({ value }),
        jsonSchema: { input: () => ({}), output: () => { throw new Error('not supported') } },
      },
    }
    const result = validatorOf(defineMongocampCollection({ name: 'orders', schema: throwing }))
    expect(result.jsonSchema).toBeUndefined()
    expect(result.warnings).toEqual([expect.stringContaining('cannot be exported as JSON Schema')])
  })
})

describe('JSON Schema to $jsonSchema', () => {
  it('maps the types to BSON types; integers are whole numbers also when stored as double', () => {
    expect(toMongoJsonSchema({ type: 'object', properties: { a: { type: 'integer' }, b: { type: 'number' }, c: { type: ['string', 'null'] }, d: { type: 'boolean' }, e: { type: 'integer', multipleOf: 5 } } }).jsonSchema).toEqual({
      bsonType: 'object',
      properties: {
        a: { bsonType: ['int', 'long', 'double'], multipleOf: 1 },
        b: { bsonType: ['double', 'int', 'long', 'decimal'] },
        c: { bsonType: ['string', 'null'] },
        d: { bsonType: 'bool' },
        e: { bsonType: ['int', 'long', 'double'], multipleOf: 5 },
      },
    })
  })

  it('inlines $refs and cuts recursion with a warning', () => {
    const result = toMongoJsonSchema({
      $defs: { item: { type: 'object', properties: { sku: { type: 'string' } } }, node: { type: 'object', properties: { child: { $ref: '#/$defs/node' } } } },
      type: 'object',
      properties: { item: { $ref: '#/$defs/item' }, tree: { $ref: '#/$defs/node' }, lost: { $ref: '#/$defs/missing' } },
    })
    expect((result.jsonSchema!.properties as Record<string, unknown>).item).toEqual({ bsonType: 'object', properties: { sku: { bsonType: 'string' } } })
    expect(result.warnings).toEqual(expect.arrayContaining([expect.stringContaining('recursive schema cut'), 'lost: unknown $ref #/$defs/missing, no constraint']))
  })

  it('turns const into enum, numeric exclusive bounds into draft 4, prefixItems into items', () => {
    expect(toMongoJsonSchema({ type: 'object', properties: { k: { const: 'x' }, n: { type: 'number', exclusiveMinimum: 0 }, t: { type: 'array', prefixItems: [{ type: 'string' }], items: false } } }).jsonSchema).toEqual({
      bsonType: 'object',
      properties: {
        k: { enum: ['x'] },
        n: { bsonType: ['double', 'int', 'long', 'decimal'], minimum: 0, exclusiveMinimum: true },
        t: { bsonType: 'array', items: [{ bsonType: 'string' }], additionalItems: false },
      },
    })
  })

  it('drops annotations silently and unknown keywords with a warning', () => {
    const result = toMongoJsonSchema({ $schema: 'x', type: 'object', properties: { a: { type: 'string', format: 'email', default: 'x', propertyNames: { pattern: 'a' } } }, unevaluatedProperties: false })
    expect(result.jsonSchema).toEqual({ bsonType: 'object', properties: { a: { bsonType: 'string' } } })
    expect(result.warnings).toEqual(['a: propertyNames is not supported by MongoDB and was dropped', '(root): unevaluatedProperties is not supported by MongoDB and was dropped'])
  })

  it('allows _id when no other properties are allowed, and leaves an empty required out', () => {
    expect(toMongoJsonSchema({ type: 'object', properties: { a: { type: 'string' } }, required: [], additionalProperties: false }).jsonSchema)
      .toEqual({ bsonType: 'object', properties: { _id: {}, a: { bsonType: 'string' } }, additionalProperties: false })
  })
})
