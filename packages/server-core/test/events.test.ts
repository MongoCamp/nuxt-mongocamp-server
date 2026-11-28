import { describe, expect, it } from 'vitest'
import { EventBus } from '../src/events/bus'

// the event bus that replaces mongocamp-server `EventSystem.scala` (`EventSystemSuite`: a failing publish does not throw)

const user = { userId: 'admin', password: 'x', apiKey: null, roles: [] }

describe('event bus', () => {
  it('delivers an event with id, date and name to its listeners until they are removed', async () => {
    const bus = new EventBus()
    const received: unknown[] = []
    expect(bus.has('user:login')).toBe(false)
    const remove = bus.on('user:login', (event) => {
      received.push(event)
    })
    expect(bus.has('user:login')).toBe(true)
    bus.publish('user:login', { user })
    await Promise.resolve()
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ name: 'user:login', user })
    expect(typeof (received[0] as { id: string }).id).toBe('string')
    remove()
    remove()
    expect(bus.has('user:login')).toBe(false)
    bus.publish('user:login', { user })
    await Promise.resolve()
    expect(received).toHaveLength(1)
  })

  it('does not throw for a failing listener, the failure is logged', async () => {
    const logged: string[] = []
    const bus = new EventBus(message => logged.push(message))
    bus.on('user:logout', () => {
      throw new Error('broken')
    })
    bus.on('server:started', async () => {
      throw new Error('broken async')
    })
    expect(() => bus.publish('user:logout', { user })).not.toThrow()
    expect(() => bus.publish('server:started', {})).not.toThrow()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(logged).toEqual(['could not publish event <user:logout>', 'could not publish event <server:started>'])
  })
})
