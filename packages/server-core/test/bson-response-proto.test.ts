import { describe, expect, it } from 'vitest'
import { documentToJson } from '../src/bson/response'

// 3.0.0 (plan 12 phase 20): the conversion builds the answer with a loop; a stored field named __proto__ stays an own field

describe('documentToJson with a field __proto__', () => {
  it('keeps it as data in every mode, the prototype stays Object', () => {
    const stored = JSON.parse('{"a":1,"__proto__":{"polluted":true}}') as Record<string, unknown>
    for (const mode of ['plain', 'relaxed', 'canonical'] as const) {
      const json = documentToJson(stored, mode)
      expect(Object.getPrototypeOf(json)).toBe(Object.prototype)
      expect(Object.prototype.hasOwnProperty.call(json, '__proto__')).toBe(true)
      expect((json as { polluted?: unknown }).polluted).toBeUndefined()
      expect(JSON.stringify(json)).toContain('"__proto__":{"polluted":true}')
    }
  })
})
