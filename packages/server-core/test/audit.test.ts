import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { auditRecords } from '../src/collections/audit'
import { resolveBehaviours } from '../src/collections/behaviours'
import { defineMongocampCollection } from '../src/collections/declarations'
import { EventBus } from '../src/events/bus'

// 2.3.0 (plan 04 phase 9): audit records, and event listeners for some collections only

const at = new Date('2026-05-05T00:00:00Z')
const declared = {
  definition: defineMongocampCollection({ name: 'orders', schema: z.object({}), audit: { retentionDays: 10 } }),
  databaseName: 'shop',
  validation: 'warn' as const,
  behaviours: resolveBehaviours({ audit: { retentionDays: 10 } }),
  indexes: [], refs: [],
}

describe('audit records', () => {
  it('hold operation, user, time, before and after, and expire after the retention', () => {
    const records = auditRecords({ declared, operation: 'update', user: 'eve', at, documents: [{ before: { _id: 1, n: 1 }, after: { _id: 1, n: 2 } }] })
    expect(records).toEqual([{ collection: 'orders', database: 'shop', documentId: 1, operation: 'update', user: 'eve', at, before: { _id: 1, n: 1 }, after: { _id: 1, n: 2 }, expiresAt: new Date('2026-05-15T00:00:00Z') }])
  })

  it('add a summary when more documents were written than recorded', () => {
    const records = auditRecords({ declared, operation: 'delete', user: 'eve', at, documents: [{ before: { _id: 1 } }], count: 5 })
    expect(records).toHaveLength(2)
    expect(records[1]).toMatchObject({ operation: 'delete', summary: { count: 5, recorded: 1 } })
    expect(records[1]).not.toHaveProperty('documentId')
  })
})

describe('event listeners for some collections', () => {
  it('get only the events of their collections and make expensive parts be read only for them', async () => {
    const bus = new EventBus()
    const received: string[] = []
    const remove = bus.on('document:update', (event) => {
      received.push(event.collectionName)
    }, { collections: name => name === 'audited' })
    expect(bus.has('document:update')).toBe(false)
    expect(bus.has('document:update', 'other')).toBe(false)
    expect(bus.has('document:update', 'audited')).toBe(true)
    const user = { userId: 'u', password: '', apiKey: null, roles: [] }
    for (const collectionName of ['other', 'audited']) {
      bus.publish('document:update', { user, collectionName, updateResponse: { wasAcknowledged: true, matchedCount: 1, modifiedCount: 1 } as never, oldValues: [] })
    }
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(received).toEqual(['audited'])
    remove()
    expect(bus.has('document:update', 'audited')).toBe(false)
  })
})
