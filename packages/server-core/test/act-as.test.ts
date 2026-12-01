import { describe, expect, it } from 'vitest'
import type { Role, UserInformation } from '../src/auth/model'
import { actingIdentity, actingUser, AuthorizedUser } from '../src/auth/model'
import { byAdministrator, preservesOnInsert, preservesOwnerOnInsert, resolveBehaviours, timestampPaths } from '../src/collections/behaviours'
import { stampInsert } from '../src/collections/timestamps'

// 2.7.0: an administrator acting for a user (X-AUTH-ACT-AS) and timestamps.preserveOnInsert

const user = (userId: string, roles: string[] = []): UserInformation => ({ userId, password: '', apiKey: null, roles })
const adminRole: Role = { name: 'admin', isAdmin: true, collectionGrants: [] }
const readerRole: Role = { name: 'reader', isAdmin: false, collectionGrants: [{ name: 'notes', read: true, write: false, administrate: false, grantType: 'COLLECTION' }] }

describe('acting for a user', () => {
  const admin = new AuthorizedUser(user('service', ['admin']), [adminRole])
  const alice = new AuthorizedUser(user('alice', ['reader']), [readerRole])

  it('keeps the rights of the caller and names the acting user', () => {
    const acting = admin.actingAs(alice)
    expect(acting.userId).toBe('service')
    expect(acting.isAdmin).toBe(true)
    expect(acting.canWrite('anything')).toBe(true)
    expect(acting.acting.userId).toBe('alice')
    expect(acting.actingFor?.isAdmin).toBe(false)
  })

  it('is the user itself without act-as', () => {
    expect(alice.acting).toBe(alice)
    expect(actingUser(alice)).toEqual({ user: alice.user })
    expect(actingIdentity(alice)).toEqual({ user: alice.user, isAdmin: false })
  })

  it('gives the behaviours the acting user, its admin flag and the caller as actedBy', () => {
    expect(actingIdentity(admin.actingAs(alice))).toEqual({ user: alice.user, isAdmin: false, actedBy: admin.user })
    expect(actingUser(admin.actingAs(alice))).toEqual({ user: alice.user, actedBy: admin.user })
  })
})

describe('timestamps.preserveOnInsert', () => {
  const timestamps = resolveBehaviours({ timestamps: { createdAt: 'm.created', updatedAt: 'm.updated', createdBy: 'm.by', preserveOnInsert: true } }).timestamps!

  it('resolves the option and leaves it out when false', () => {
    expect(timestamps.preserveOnInsert).toBe(true)
    expect(resolveBehaviours({ timestamps: { preserveOnInsert: false } }).timestamps).toEqual({ createdAt: 'createdAt', updatedAt: 'updatedAt' })
    expect(() => resolveBehaviours({ timestamps: { preserveOnInsert: 1 as unknown as boolean } })).toThrow(/preserveOnInsert/)
    expect(timestampPaths(timestamps)).toEqual(['m.created', 'm.updated', 'm.by'])
  })

  it('applies to administrators and to requests acting for a user only', () => {
    expect(preservesOnInsert(timestamps, { isAdmin: true })).toBe(true)
    expect(preservesOnInsert(timestamps, { isAdmin: false, actedBy: user('service') })).toBe(true)
    expect(preservesOnInsert(timestamps, { isAdmin: false })).toBe(false)
    expect(preservesOnInsert(resolveBehaviours({ timestamps: true }).timestamps, { isAdmin: true })).toBe(false)
    expect(preservesOnInsert(undefined, { isAdmin: true })).toBe(false)
  })

  it('resolves owner.preserveOnInsert the same way', () => {
    const owner = resolveBehaviours({ owner: { field: 'm.by', preserveOnInsert: true } }).owner
    expect(owner).toEqual({ field: 'm.by', read: 'own', adminBypass: true, preserveOnInsert: true })
    expect(preservesOwnerOnInsert(owner, { isAdmin: true })).toBe(true)
    expect(preservesOwnerOnInsert(owner, { isAdmin: false })).toBe(false)
    expect(preservesOwnerOnInsert(resolveBehaviours({ owner: true }).owner, { isAdmin: true })).toBe(false)
    expect(byAdministrator({ actedBy: user('service') })).toBe(true)
  })

  it('stamps only the missing fields when the sent ones are kept', () => {
    const now = new Date('2026-01-01T00:00:00Z')
    const created = new Date('2020-01-01T00:00:00Z')
    const kept = { m: { created } }
    stampInsert(kept, timestamps, { now, userId: 'alice' }, true)
    expect(kept).toEqual({ m: { created, updated: now, by: 'alice' } })
    const overwritten = { m: { created, by: 'bob' } }
    stampInsert(overwritten, timestamps, { now, userId: 'alice' })
    expect(overwritten).toEqual({ m: { created: now, updated: now, by: 'alice' } })
  })
})
