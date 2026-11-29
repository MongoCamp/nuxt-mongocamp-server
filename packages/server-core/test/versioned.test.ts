import { describe, expect, it } from 'vitest'
import { resolveBehaviours } from '../src/collections/behaviours'
import { versionInDocument, versionInUpdate, withIncrement, withVersion } from '../src/collections/versioned'

// 2.3.0 (plan 04 phase 8): the version of a write, its condition and the increase of the counter

const counter = resolveBehaviours({ versioned: true }).versioned!
const stamp = resolveBehaviours({ timestamps: { updatedAt: 'meta.updated' }, versioned: { mode: 'timestamp' } }).versioned!
const at = new Date('2026-04-04T00:00:00Z')

describe('versioned', () => {
  it('finds the sent version in a document and in the $set of an update, also below a parent object', () => {
    expect(versionInDocument({ text: 'a', _v: 3 }, counter)).toBe(3)
    expect(versionInDocument({ meta: { updated: at } }, stamp)).toBe(at)
    expect(versionInUpdate({ $set: { _v: 2, text: 'b' } }, counter)).toBe(2)
    expect(versionInUpdate({ $set: { 'meta.updated': at } }, stamp)).toBe(at)
    expect(versionInUpdate({ $set: { meta: { updated: at } } }, stamp)).toBe(at)
    expect(versionInUpdate({ $unset: { _v: '' } }, counter)).toBeUndefined()
  })

  it('adds the version to the filter and the increase to the update (counter only)', () => {
    expect(withVersion({}, counter, 2)).toEqual({ _v: 2 })
    expect(withVersion({ _id: 'x' }, stamp, at)).toEqual({ $and: [{ _id: 'x' }, { 'meta.updated': at }] })
    expect(withIncrement({ $set: { a: 1 }, $inc: { n: 2 } }, counter)).toEqual({ $set: { a: 1 }, $inc: { n: 2, _v: 1 } })
    expect(withIncrement({ $set: { a: 1 } }, stamp)).toEqual({ $set: { a: 1 } })
  })
})
