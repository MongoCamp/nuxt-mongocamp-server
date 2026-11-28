import { describe, expect, it } from 'vitest'
import { tokenize } from '../src/lucene/tokenizer'

// ported from mongodb-driver `lucene/MongoCampTokenizerSuite.scala` (the thread tests do not apply to JavaScript)

const tokens = (text: string, max?: number) => tokenize(text, max).map(token => [token.term, token.start, token.end])

describe('tokenizer', () => {
  it('splits only at whitespace', () => {
    expect(tokens('john.doe@example.com  2014-04-19T22:44:27+02:00\tjohn+tag@example.com\n')).toEqual([
      ['john.doe@example.com', 0, 20],
      ['2014-04-19T22:44:27+02:00', 22, 47],
      ['john+tag@example.com', 48, 68],
    ])
  })

  it('removes leading and trailing single quotes', () => {
    expect(tokens('\'value1\' \'a b\' o\'brien@example.com \'\'')).toEqual([['value1', 1, 7], ['a', 10, 11], ['b', 12, 13], ['o\'brien@example.com', 15, 34]])
  })

  it('has no tokens for empty and whitespace only input', () => {
    expect(tokens('')).toEqual([])
    expect(tokens('   \t\n')).toEqual([])
  })

  it('splits tokens longer than the max token length', () => {
    expect(tokens('abcdefg hi', 3)).toEqual([['abc', 0, 3], ['def', 3, 6], ['g', 6, 7], ['hi', 8, 10]])
  })

  it('does not split at a non-breaking space, like Character.isWhitespace', () => {
    expect(tokens('a\u00A0b c')).toEqual([['a\u00A0b', 0, 3], ['c', 4, 5]])
  })
})
