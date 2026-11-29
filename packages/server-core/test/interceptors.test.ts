import { createHooks } from 'hookable'
import { describe, expect, it } from 'vitest'
import { forwardInterceptorsToHooks } from '../src/events/hooks'
import { WriteInterceptors } from '../src/events/interceptors'
import type { WriteInterceptorPayloads } from '../src/events/interceptors'
import { MongocampError } from '../src/http/errors'

// before-hooks of the document writes (plan 03 phase 1): awaited, in order, mutating, able to refuse a write

const user = { userId: 'admin', password: 'x', apiKey: null, roles: [] }

function insertPayload(): WriteInterceptorPayloads['document:beforeInsert'] {
  return { user, collectionName: 'orders', databaseName: 'test', documents: [{ qty: 1 }], source: 'insert' }
}

describe('write interceptors', () => {
  it('runs the interceptors in registration order and awaits each one', async () => {
    const interceptors = new WriteInterceptors()
    const calls: string[] = []
    interceptors.on('document:beforeInsert', async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
      calls.push('first')
    })
    interceptors.on('document:beforeInsert', () => {
      calls.push('second')
    })
    await interceptors.run('document:beforeInsert', insertPayload())
    expect(calls).toEqual(['first', 'second'])
  })

  it('passes the changes of an interceptor to the next one and to the caller', async () => {
    const interceptors = new WriteInterceptors()
    interceptors.on('document:beforeInsert', (event) => {
      event.documents[0]!.createdBy = event.user.userId
      event.documents.push({ qty: 2 })
    })
    let seen: unknown
    interceptors.on('document:beforeInsert', (event) => {
      seen = structuredClone(event.documents)
    })
    interceptors.on('document:beforeUpdate', (event) => {
      event.filter = { ...event.filter, tenant: 'a' }
      event.update = { $set: { checked: true } }
    })
    const insert = await interceptors.run('document:beforeInsert', insertPayload())
    expect(seen).toEqual([{ qty: 1, createdBy: 'admin' }, { qty: 2 }])
    expect(insert.documents).toEqual([{ qty: 1, createdBy: 'admin' }, { qty: 2 }])
    const update = await interceptors.run('document:beforeUpdate', { user, collectionName: 'orders', databaseName: 'test', filter: { qty: 1 }, update: { $set: { qty: 3 } }, many: true })
    expect(update.filter).toEqual({ qty: 1, tenant: 'a' })
    expect(update.update).toEqual({ $set: { checked: true } })
  })

  it('rejects with the error of a refusing interceptor and skips the later ones', async () => {
    const interceptors = new WriteInterceptors()
    let laterRan = false
    interceptors.on('document:beforeDelete', () => {
      throw MongocampError.forbidden('orders are never deleted')
    })
    interceptors.on('document:beforeDelete', () => {
      laterRan = true
    })
    const result = interceptors.run('document:beforeDelete', { user, collectionName: 'orders', databaseName: 'test', filter: { _id: 1 }, many: false })
    await expect(result).rejects.toBeInstanceOf(MongocampError)
    await expect(result).rejects.toMatchObject({ status: 403, message: 'orders are never deleted' })
    expect(laterRan).toBe(false)
  })

  it('rejects for an async interceptor that fails, with any error', async () => {
    const interceptors = new WriteInterceptors()
    interceptors.on('document:beforeReplace', async () => {
      throw new Error('broken')
    })
    await expect(interceptors.run('document:beforeReplace', { user, collectionName: 'orders', databaseName: 'test', filter: { _id: 1 }, document: {} }))
      .rejects.toThrow('broken')
  })

  it('tells whether an interceptor is registered, until it is removed', async () => {
    const interceptors = new WriteInterceptors()
    expect(interceptors.has('document:beforeInsert')).toBe(false)
    let calls = 0
    const remove = interceptors.on('document:beforeInsert', () => {
      calls++
    })
    expect(interceptors.has('document:beforeInsert')).toBe(true)
    expect(interceptors.has('document:beforeDelete')).toBe(false)
    await interceptors.run('document:beforeInsert', insertPayload())
    remove()
    remove()
    expect(interceptors.has('document:beforeInsert')).toBe(false)
    const payload = insertPayload()
    expect(await interceptors.run('document:beforeInsert', payload)).toBe(payload)
    expect(calls).toBe(1)
  })
})

describe('write interceptors as hooks of the host', () => {
  it('runs mongocamp:document:before* after the own interceptors, with their changes, and stops on request', async () => {
    const interceptors = new WriteInterceptors()
    const hooks = createHooks<Record<string, (payload: WriteInterceptorPayloads['document:beforeInsert']) => void>>()
    const stop = forwardInterceptorsToHooks({ interceptors }, hooks)
    // a hook system without listener costs nothing: no payload is built
    expect(interceptors.has('document:beforeInsert')).toBe(false)
    const order: string[] = []
    interceptors.on('document:beforeInsert', (event) => {
      order.push('own')
      event.documents[0]!.own = true
    })
    // added after the bridge: counted right away
    hooks.hook('mongocamp:document:beforeInsert', async (event) => {
      await new Promise(resolve => setTimeout(resolve, 5))
      order.push(`host saw own=${String(event.documents[0]!.own)}`)
      event.documents[0]!.host = true
    })
    expect(interceptors.has('document:beforeInsert')).toBe(true)
    expect(interceptors.has('document:beforeDelete')).toBe(false)
    const payload = await interceptors.run('document:beforeInsert', insertPayload())
    expect(order).toEqual(['own', 'host saw own=true'])
    expect(payload.documents).toEqual([{ qty: 1, own: true, host: true }])
    stop()
    order.length = 0
    await interceptors.run('document:beforeInsert', insertPayload())
    expect(order).toEqual(['own'])
  })

  it('rejects with the error of a refusing host hook', async () => {
    const interceptors = new WriteInterceptors()
    const hooks = createHooks<Record<string, () => void>>()
    forwardInterceptorsToHooks({ interceptors }, hooks)
    hooks.hook('mongocamp:document:beforeDelete', () => {
      throw MongocampError.forbidden('never deleted')
    })
    await expect(interceptors.run('document:beforeDelete', { user, collectionName: 'orders', databaseName: 'test', filter: {}, many: true }))
      .rejects.toMatchObject({ status: 403 })
  })
})

describe('the stage validate', () => {
  it('runs after the interceptors of the stage change and the hooks of the host, whenever it was registered', async () => {
    const interceptors = new WriteInterceptors()
    const hooks = createHooks<Record<string, () => void>>()
    const order: string[] = []
    interceptors.on('document:beforeInsert', () => {
      order.push('validate')
    }, { stage: 'validate' })
    forwardInterceptorsToHooks({ interceptors }, hooks)
    hooks.hook('mongocamp:document:beforeInsert', () => {
      order.push('host')
    })
    const remove = interceptors.on('document:beforeInsert', () => {
      order.push('change')
    })
    await interceptors.run('document:beforeInsert', insertPayload())
    expect(order).toEqual(['change', 'host', 'validate'])
    remove()
    expect(interceptors.has('document:beforeInsert')).toBe(true)
  })
})
