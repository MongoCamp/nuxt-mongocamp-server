import { createHooks } from 'hookable'
import { ObjectId } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { resolveBehaviours } from '../src/collections/behaviours'
import { withSystemFields } from '../src/collections/mongo-jsonschema'
import { getPath, guardedPaths, setPath, stripDocument, stripUpdate } from '../src/collections/protect'
import { forwardInterceptorsToHooks } from '../src/events/hooks'
import { WriteInterceptors } from '../src/events/interceptors'

// 2.4.0 (plan 04 phase 2): fields of behaviours and protected fields cannot be written by clients; the validator types them

const behaviours = resolveBehaviours({
  timestamps: { createdAt: 'metaData.created', updatedAt: 'metaData.updated', createdBy: 'metaData.createdBy' },
  versioned: true,
  protectedFields: ['public', 'settings.flags'],
})
const { system, protected: protectedPaths } = guardedPaths(behaviours)
const all = [...system, ...protectedPaths]

describe('guarded paths', () => {
  it('are the fields of behaviours and the protected fields', () => {
    expect(system).toEqual(['metaData.created', 'metaData.updated', 'metaData.createdBy', '_v'])
    expect(protectedPaths).toEqual(['public', 'settings.flags'])
  })

  it('are removed from a document, nested ones too, without touching the input', () => {
    const id = new ObjectId()
    const input = { _id: id, text: 'a', public: true, _v: 7, metaData: { created: new Date(), tags: ['x'] }, settings: { flags: 1, theme: 'dark' } }
    expect(stripDocument(input, all)).toEqual({ _id: id, text: 'a', metaData: { tags: ['x'] }, settings: { theme: 'dark' } })
    expect(input.metaData.created).toBeInstanceOf(Date)
    expect(input.public).toBe(true)
  })

  it('are removed from updates; an object on a parent of a field of a behaviour is set field by field', () => {
    expect(stripUpdate({
      $set: { 'text': 'b', 'public': false, 'metaData.created': new Date(0), 'settings.flags.a': 1, 'metaData': { tags: ['y'], created: new Date(0), nested: { a: 1 } } },
      $unset: { metaData: '', note: '' },
      $inc: { _v: 5, count: 1 },
    }, all, system)).toEqual({
      $set: { 'text': 'b', 'metaData.tags': ['y'], 'metaData.nested.a': 1 },
      $unset: { note: '' },
      $inc: { count: 1 },
    })
  })

  it('leave an update that only touched guarded fields as an empty $set', () => {
    expect(stripUpdate({ $set: { public: true, _v: 1 } }, all, system)).toEqual({ $set: {} })
  })

  it('are read and written by dot path', () => {
    const document: Record<string, unknown> = { a: { b: 1 }, c: 'x' }
    setPath(document, 'a.d.e', 2)
    setPath(document, 'c.f', 3)
    expect(document).toEqual({ a: { b: 1, d: { e: 2 } }, c: { f: 3 } })
    expect([getPath(document, 'a.d.e'), getPath(document, 'a.x'), getPath(document, 'a.b.c')]).toEqual([2, undefined, undefined])
  })
})

describe('validator with the fields of behaviours', () => {
  it('types them as properties, nested ones in nested objects, without requiring them', () => {
    const jsonSchema = { bsonType: 'object', properties: { _id: {}, text: { bsonType: 'string' }, metaData: { bsonType: 'object', properties: { tags: { bsonType: 'array' } }, additionalProperties: false } }, required: ['text'], additionalProperties: false }
    expect(withSystemFields(jsonSchema, behaviours)).toEqual({
      bsonType: 'object',
      properties: {
        _id: {},
        text: { bsonType: 'string' },
        metaData: { bsonType: 'object', properties: { tags: { bsonType: 'array' }, created: { bsonType: 'date' }, updated: { bsonType: 'date' }, createdBy: { bsonType: 'string' } }, additionalProperties: false },
        _v: { bsonType: ['int', 'long'] },
      },
      required: ['text'],
      additionalProperties: false,
    })
    expect(jsonSchema.properties.metaData.properties).toEqual({ tags: { bsonType: 'array' } })
    expect(withSystemFields({ bsonType: 'object' }, resolveBehaviours({ softDelete: true, owner: true }))).toEqual({ bsonType: 'object', properties: { owner: { bsonType: 'string' }, deletedAt: { bsonType: 'date' } } })
    expect(withSystemFields(jsonSchema, resolveBehaviours({ audit: true }))).toBe(jsonSchema)
  })
})

describe('interceptor stages', () => {
  it('run guard, change, the hooks of the host, validate and system in this order', async () => {
    const interceptors = new WriteInterceptors()
    const order: string[] = []
    const hooks = createHooks<Record<string, () => void>>()
    forwardInterceptorsToHooks({ interceptors }, hooks)
    hooks.hook('mongocamp:document:beforeDelete', () => {
      order.push('host')
    })
    for (const stage of ['system', 'validate', 'change', 'guard'] as const) {
      interceptors.on('document:beforeDelete', () => {
        order.push(stage)
      }, { stage })
    }
    await interceptors.run('document:beforeDelete', { user: { userId: 'u', password: '', apiKey: null, roles: [] }, collectionName: 'c', databaseName: 'd', filter: {}, many: false })
    expect(order).toEqual(['guard', 'change', 'host', 'validate', 'system'])
  })
})
