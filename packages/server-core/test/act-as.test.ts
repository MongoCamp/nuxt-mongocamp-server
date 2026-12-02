import { describe, expect, it } from 'vitest'
import type { Role, UserInformation } from '../src/auth/model'
import { actingIdentity, actingUser, AuthorizedUser } from '../src/auth/model'
import { byAdministrator, changePaths, preservesOnInsert, preservesOnUpdate, preservesOwnerOnInsert, resolveBehaviours, timestampPaths } from '../src/collections/behaviours'
import { stripUpdate } from '../src/collections/protect'
import { stampInsert, stampReplace, stampUpdate } from '../src/collections/timestamps'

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

describe('timestamps.preserveOnUpdate with keepTimestamps (2.8.0)', () => {
  const timestamps = resolveBehaviours({ timestamps: { createdAt: 'm.created', updatedAt: 'm.updated', createdBy: 'm.by', updatedBy: 'm.changedBy', preserveOnUpdate: true } }).timestamps!
  const admin = new AuthorizedUser(user('service', ['admin']), [adminRole])
  const alice = new AuthorizedUser(user('alice', ['reader']), [readerRole])
  const now = new Date('2026-01-01T00:00:00Z')
  const sent = new Date('2020-01-01T00:00:00Z')

  it('resolves the option, refuses a non boolean and names the change fields', () => {
    expect(timestamps.preserveOnUpdate).toBe(true)
    expect(resolveBehaviours({ timestamps: { preserveOnUpdate: false } }).timestamps).toEqual({ createdAt: 'createdAt', updatedAt: 'updatedAt' })
    expect(() => resolveBehaviours({ timestamps: { preserveOnUpdate: 'yes' as unknown as boolean } })).toThrow(/preserveOnUpdate/)
    expect(changePaths(timestamps)).toEqual(['m.updated', 'm.changedBy'])
  })

  it('needs the option, the request flag and an administrator (also acting)', () => {
    expect(preservesOnUpdate(timestamps, { isAdmin: true, keepTimestamps: true })).toBe(true)
    expect(preservesOnUpdate(timestamps, { isAdmin: false, actedBy: user('service'), keepTimestamps: true })).toBe(true)
    expect(preservesOnUpdate(timestamps, { isAdmin: true })).toBe(false)
    expect(preservesOnUpdate(timestamps, { isAdmin: false, keepTimestamps: true })).toBe(false)
    expect(preservesOnUpdate(resolveBehaviours({ timestamps: true }).timestamps, { isAdmin: true, keepTimestamps: true })).toBe(false)
  })

  it('sets the request flag for administrators only and keeps it when acting', () => {
    expect(admin.keepingTimestamps().keepTimestamps).toBe(true)
    expect(alice.keepingTimestamps().keepTimestamps).toBe(false)
    expect(actingIdentity(admin.keepingTimestamps().actingAs(alice))).toEqual({ user: alice.user, isAdmin: false, actedBy: admin.user, keepTimestamps: true })
    expect(actingIdentity(admin)).not.toHaveProperty('keepTimestamps')
  })

  it('keeps the sent change fields of an update and stamps the missing ones', () => {
    expect(stampUpdate({ $set: { 'm.changedBy': 'script:x' } }, timestamps, { now, userId: 'alice' }, true))
      .toEqual({ $set: { 'm.changedBy': 'script:x', 'm.updated': now } })
    expect(stampUpdate({ $set: { 'm.updated': sent, 'm.changedBy': 'script:x' } }, timestamps, { now, userId: 'alice' }, true))
      .toEqual({ $set: { 'm.updated': sent, 'm.changedBy': 'script:x' } })
    expect(stampUpdate({ $set: { 'm.updated': sent } }, timestamps, { now, userId: 'alice' }))
      .toEqual({ $set: { 'm.updated': now, 'm.changedBy': 'alice' } })
  })

  it('keeps the sent change fields of a replace', () => {
    const document = { m: { created: sent, updated: sent, changedBy: 'script:x' } }
    stampReplace(document, timestamps, { now, userId: 'alice' }, true)
    expect(document.m).toEqual({ created: sent, by: 'alice', updated: sent, changedBy: 'script:x' })
  })

  it('lets the guard keep a $set of the change fields only (also inside a $set of the parent)', () => {
    const guarded = timestampPaths(timestamps).filter(path => !changePaths(timestamps).includes(path))
    const system = timestampPaths(timestamps)
    expect(stripUpdate({ $set: { 'm.updated': sent, 'm.created': sent }, $unset: { 'm.changedBy': '' } }, guarded, system, changePaths(timestamps)))
      .toEqual({ $set: { 'm.updated': sent } })
    expect(stripUpdate({ $set: { m: { changedBy: 'script:x', by: 'bob' } } }, guarded, system, changePaths(timestamps)))
      .toEqual({ $set: { 'm.changedBy': 'script:x' } })
  })
})
