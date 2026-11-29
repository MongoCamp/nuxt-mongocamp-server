import type { BooleanClause, LuceneQuery } from './query'
import { describeQuery, LuceneQueryError } from './query'
import { tokenize } from './tokenizer'

/**
 * The classic Lucene query parser (`org.apache.lucene.queryparser.classic.QueryParser`, Lucene 10, default operator OR, leading
 * wildcards allowed) with the changes of `MongoCampLuceneQueryParser`:
 * - quoted values are exact values (no phrase); since 2.1.0 a `*` in quotes is a literal `*` too, as in Lucene (2.0: a wildcard)
 * - `field:>=value`, `>`, `<`, `<=` are open ranges, `_exists_:field` is an exists query
 *
 * The lexer follows the token definitions of `QueryParser.jj` (longest match, ties go to the token declared first), the parser its
 * grammar and `QueryParserBase.addClause`.
 */

type TokenKind
  = | 'AND' | 'OR' | 'NOT' | 'PLUS' | 'MINUS' | 'BAREOPER' | 'LPAREN' | 'RPAREN' | 'COLON' | 'STAR' | 'CARAT' | 'QUOTED' | 'TERM'
    | 'FUZZY_SLOP' | 'PREFIXTERM' | 'WILDTERM' | 'REGEXPTERM' | 'RANGEIN_START' | 'RANGEEX_START'
    | 'NUMBER'
    | 'RANGE_TO' | 'RANGEIN_END' | 'RANGEEX_END' | 'RANGE_QUOTED' | 'RANGE_GOOP'
    | 'EOF'

interface LexToken {
  kind: TokenKind
  image: string
  column: number
}

const queryWhitespace = new Set([' ', '\t', '\n', '\r', '\u3000'])
const notTermStart = new Set([' ', '\t', '\n', '\r', '\u3000', '+', '-', '!', '(', ')', ':', '^', '[', ']', '"', '{', '}', '~', '*', '?', '\\', '/'])

export const ExistsField = '_exists_'

function parseError(input: string, detail: string): LuceneQueryError {
  return new LuceneQueryError(`Cannot parse '${input}': ${detail}`)
}

class Lexer {
  private position = 0
  private state: 'DEFAULT' | 'RANGE' | 'BOOST' = 'DEFAULT'

  constructor(private readonly input: string) {}

  /** Length of an escaped character (`\x`) at `index`, 0 if there is none. */
  private escaped(index: number): number {
    return this.input[index] === '\\' && index + 1 < this.input.length ? 2 : 0
  }

  private termStartLength(index: number): number {
    const char = this.input[index]
    if (char === undefined) {
      return 0
    }
    return this.escaped(index) || (notTermStart.has(char) ? 0 : 1)
  }

  private termCharLength(index: number): number {
    const char = this.input[index]
    return this.termStartLength(index) || (char === '-' || char === '+' ? 1 : 0)
  }

  private termCharsFrom(index: number, wildcards = false): number {
    let end = index
    while (end < this.input.length) {
      const length = this.termCharLength(end) || (wildcards && (this.input[end] === '*' || this.input[end] === '?') ? 1 : 0)
      if (length === 0) {
        break
      }
      end += length
    }
    return end - index
  }

  private matchDefault(index: number): Array<[TokenKind, number]> {
    const text = this.input
    const char = text[index]!
    const candidates: Array<[TokenKind, number]> = []
    if (text.startsWith('AND', index)) {
      candidates.push(['AND', 3])
    }
    else if (text.startsWith('&&', index)) {
      candidates.push(['AND', 2])
    }
    if (text.startsWith('OR', index)) {
      candidates.push(['OR', 2])
    }
    else if (text.startsWith('||', index)) {
      candidates.push(['OR', 2])
    }
    if (text.startsWith('NOT', index)) {
      candidates.push(['NOT', 3])
    }
    else if (char === '!') {
      candidates.push(['NOT', 1])
    }
    if (char === '+') {
      candidates.push(['PLUS', 1])
    }
    if (char === '-') {
      candidates.push(['MINUS', 1])
    }
    if ((char === '+' || char === '-' || char === '!') && queryWhitespace.has(text[index + 1] ?? '')) {
      candidates.push(['BAREOPER', 2])
    }
    const single: Record<string, TokenKind> = { '(': 'LPAREN', ')': 'RPAREN', ':': 'COLON', '*': 'STAR', '^': 'CARAT' }
    if (single[char]) {
      candidates.push([single[char]!, 1])
    }
    if (char === '"') {
      // "\"" (~["\"", "\\"] | "\\" ~[])* "\""
      let end = index + 1
      let closed = false
      while (end < text.length) {
        if (text[end] === '"') {
          closed = true
          break
        }
        if (text[end] === '\\') {
          if (end + 1 >= text.length) {
            break
          }
          end += 2
          continue
        }
        end += 1
      }
      if (closed) {
        candidates.push(['QUOTED', end + 1 - index])
      }
    }
    const termStart = this.termStartLength(index)
    let termLength = 0
    if (termStart > 0) {
      termLength = termStart + this.termCharsFrom(index + termStart)
      candidates.push(['TERM', termLength])
    }
    if (char === '~') {
      candidates.push(['FUZZY_SLOP', 1 + this.termCharsFrom(index + 1)])
    }
    if (char === '*') {
      candidates.push(['PREFIXTERM', 1])
    }
    else if (termLength > 0 && text[index + termLength] === '*') {
      candidates.push(['PREFIXTERM', termLength + 1])
    }
    const wildStart = termStart || (char === '*' || char === '?' ? 1 : 0)
    if (wildStart > 0) {
      candidates.push(['WILDTERM', wildStart + this.termCharsFrom(index + wildStart, true)])
    }
    if (char === '/') {
      let end = index + 1
      while (end < text.length && text[end] !== '/') {
        end += text[end] === '\\' && text[end + 1] === '/' ? 2 : 1
      }
      if (text[end] === '/') {
        candidates.push(['REGEXPTERM', end + 1 - index])
      }
    }
    if (char === '[') {
      candidates.push(['RANGEIN_START', 1])
    }
    if (char === '{') {
      candidates.push(['RANGEEX_START', 1])
    }
    return candidates
  }

  private matchRange(index: number): Array<[TokenKind, number]> {
    const text = this.input
    const char = text[index]!
    const candidates: Array<[TokenKind, number]> = []
    if (text.startsWith('TO', index)) {
      candidates.push(['RANGE_TO', 2])
    }
    if (char === ']') {
      candidates.push(['RANGEIN_END', 1])
    }
    if (char === '}') {
      candidates.push(['RANGEEX_END', 1])
    }
    if (char === '"') {
      let end = index + 1
      while (end < text.length && text[end] !== '"') {
        end += text[end] === '\\' && text[end + 1] === '"' ? 2 : 1
      }
      if (text[end] === '"' && end > index + 1) {
        candidates.push(['RANGE_QUOTED', end + 1 - index])
      }
    }
    let goop = index
    while (goop < text.length && text[goop] !== ' ' && text[goop] !== ']' && text[goop] !== '}') {
      goop += 1
    }
    if (goop > index) {
      candidates.push(['RANGE_GOOP', goop - index])
    }
    return candidates
  }

  next(): LexToken {
    if (this.state !== 'BOOST') {
      while (this.position < this.input.length && queryWhitespace.has(this.input[this.position]!)) {
        this.position += 1
      }
    }
    const column = this.position
    if (this.position >= this.input.length) {
      return { kind: 'EOF', image: '', column }
    }
    let candidates: Array<[TokenKind, number]>
    if (this.state === 'BOOST') {
      const match = /^\d+(?:\.\d+)?/.exec(this.input.slice(this.position))
      candidates = match ? [['NUMBER', match[0].length]] : []
    }
    else {
      candidates = this.state === 'RANGE' ? this.matchRange(this.position) : this.matchDefault(this.position)
    }
    // longest match, the first declared token wins a tie
    let best: [TokenKind, number] | undefined
    for (const candidate of candidates) {
      if (!best || candidate[1] > best[1]) {
        best = candidate
      }
    }
    if (!best) {
      throw parseError(this.input, `Lexical error at line 1, column ${column + 1}.  Encountered: "${this.input[this.position]}"`)
    }
    const [kind, length] = best
    const image = this.input.slice(this.position, this.position + length)
    this.position += length
    if (kind === 'CARAT') {
      this.state = 'BOOST'
    }
    else if (kind === 'NUMBER' || kind === 'RANGEIN_END' || kind === 'RANGEEX_END') {
      this.state = 'DEFAULT'
    }
    else if (kind === 'RANGEIN_START' || kind === 'RANGEEX_START') {
      this.state = 'RANGE'
    }
    return { kind, image, column }
  }
}

/** `QueryParserBase.discardEscapeChar`: removes the escape characters, `\uXXXX` is a unicode character. */
export function discardEscapeChar(input: string, query = input): string {
  let output = ''
  let index = 0
  while (index < input.length) {
    const char = input[index]!
    if (char !== '\\') {
      output += char
      index += 1
      continue
    }
    if (index + 1 >= input.length) {
      throw parseError(query, 'Term can not end with escape character.')
    }
    if (input[index + 1] === 'u') {
      const hex = input.slice(index + 2, index + 6)
      if (!/^[0-9a-f]{4}$/i.test(hex)) {
        throw parseError(query, 'Truncated unicode escape sequence.')
      }
      output += String.fromCharCode(Number.parseInt(hex, 16))
      index += 6
      continue
    }
    output += input[index + 1]
    index += 2
  }
  return output
}

function escapeChars(value: string, chars: string): string {
  return [...value].map(char => (chars.includes(char) ? `\\${char}` : char)).join('')
}

const comparison = /^(>=|<=|>|<)(.+)$/

type Modifier = 'NONE' | 'REQ' | 'NOT'
type Conjunction = 'NONE' | 'AND' | 'OR'

const clauseStart = new Set<TokenKind>(['TERM', 'STAR', 'PREFIXTERM', 'WILDTERM', 'REGEXPTERM', 'BAREOPER', 'RANGEIN_START', 'RANGEEX_START', 'QUOTED', 'LPAREN'])
const queryContinue = new Set<TokenKind>([...clauseStart, 'AND', 'OR', 'NOT', 'PLUS', 'MINUS'])

class Parser {
  private readonly tokens: LexToken[] = []
  private index = 0

  constructor(private readonly input: string, private readonly defaultField: string) {
    const lexer = new Lexer(input)
    for (;;) {
      const token = lexer.next()
      this.tokens.push(token)
      if (token.kind === 'EOF') {
        break
      }
    }
  }

  private peek(offset = 0): LexToken {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)]!
  }

  private take(): LexToken {
    const token = this.peek()
    this.index += 1
    return token
  }

  private expect(kind: TokenKind): LexToken {
    const token = this.peek()
    if (token.kind !== kind) {
      throw this.unexpected(token)
    }
    return this.take()
  }

  private unexpected(token: LexToken): LuceneQueryError {
    const encountered = token.kind === 'EOF' ? '<EOF>' : `" <${token.kind}> "${token.image}" "`
    return parseError(this.input, `Encountered "${encountered}" at line 1, column ${token.column}.`)
  }

  parseTopLevel(): LuceneQuery {
    const query = this.query(this.defaultField)
    this.expect('EOF')
    // QueryParserBase.parse: a query that analyzed to nothing matches everything
    return query ?? { type: 'boolean', clauses: [] }
  }

  private query(field: string): LuceneQuery | null {
    const clauses: BooleanClause[] = []
    const mods = this.modifiers()
    const first = this.clause(field)
    this.addClause(clauses, 'NONE', mods, first)
    const firstQuery = mods === 'NONE' ? first : null
    while (queryContinue.has(this.peek().kind)) {
      const conj = this.conjunction()
      const nextMods = this.modifiers()
      this.addClause(clauses, conj, nextMods, this.clause(field))
    }
    if (clauses.length === 1 && firstQuery) {
      return firstQuery
    }
    return clauses.length === 0 ? null : { type: 'boolean', clauses }
  }

  private modifiers(): Modifier {
    const kind = this.peek().kind
    if (kind === 'PLUS') {
      this.take()
      return 'REQ'
    }
    if (kind === 'MINUS' || kind === 'NOT') {
      this.take()
      return 'NOT'
    }
    return 'NONE'
  }

  private conjunction(): Conjunction {
    const kind = this.peek().kind
    if (kind === 'AND' || kind === 'OR') {
      this.take()
      return kind
    }
    return 'NONE'
  }

  /** `QueryParserBase.addClause` with the default operator OR. */
  private addClause(clauses: BooleanClause[], conj: Conjunction, mods: Modifier, query: LuceneQuery | null): void {
    const last = clauses[clauses.length - 1]
    if (last && conj === 'AND' && last.occur !== 'MUST_NOT') {
      last.occur = 'MUST'
    }
    if (!query) {
      return
    }
    const prohibited = mods === 'NOT'
    const required = mods === 'REQ' || (conj === 'AND' && !prohibited)
    clauses.push({ occur: prohibited ? 'MUST_NOT' : required ? 'MUST' : 'SHOULD', query })
  }

  private clause(field: string): LuceneQuery | null {
    let clauseField = field
    if (this.peek().kind === 'TERM' && this.peek(1).kind === 'COLON') {
      clauseField = discardEscapeChar(this.take().image, this.input)
      this.take()
    }
    else if (this.peek().kind === 'STAR' && this.peek(1).kind === 'COLON') {
      clauseField = '*'
      this.take()
      this.take()
    }
    if (this.peek().kind === 'LPAREN') {
      this.take()
      const query = this.query(clauseField)
      this.expect('RPAREN')
      return this.boost(query)
    }
    return this.term(clauseField)
  }

  private boost(query: LuceneQuery | null): LuceneQuery | null {
    if (this.peek().kind !== 'CARAT') {
      return query
    }
    this.take()
    const value = this.expect('NUMBER').image
    // QueryParserBase.handleBoost: queries that analyzed to nothing are not boosted
    return query ? { type: 'unsupported', kind: 'BoostQuery', description: `(${describeQuery(query)})^${Number(value).toFixed(1)}` } : null
  }

  private term(field: string): LuceneQuery | null {
    const token = this.peek()
    switch (token.kind) {
      case 'TERM':
      case 'STAR':
      case 'PREFIXTERM':
      case 'WILDTERM':
      case 'REGEXPTERM':
      case 'BAREOPER': {
        this.take()
        const image = token.kind === 'BAREOPER' ? token.image.slice(0, 1) : token.image
        let fuzzy = false
        if (this.peek().kind === 'FUZZY_SLOP') {
          this.take()
          fuzzy = true
        }
        let boost: string | undefined
        if (this.peek().kind === 'CARAT') {
          this.take()
          boost = this.expect('NUMBER').image
          if (this.peek().kind === 'FUZZY_SLOP') {
            this.take()
            fuzzy = true
          }
        }
        const query = this.bareTokenQuery(field, token.kind, image, fuzzy)
        return boost !== undefined && query ? { type: 'unsupported', kind: 'BoostQuery', description: `(${describeQuery(query)})^${Number(boost).toFixed(1)}` } : query
      }
      case 'RANGEIN_START':
      case 'RANGEEX_START': {
        this.take()
        const includeLower = token.kind === 'RANGEIN_START'
        const first = this.rangePart()
        if (this.peek().kind === 'RANGE_TO') {
          this.take()
        }
        const second = this.rangePart()
        const end = this.take()
        if (end.kind !== 'RANGEIN_END' && end.kind !== 'RANGEEX_END') {
          throw this.unexpected(end)
        }
        const query: LuceneQuery = {
          type: 'range',
          field,
          lower: first,
          upper: second,
          includeLower,
          includeUpper: end.kind === 'RANGEIN_END',
        }
        return this.boost(query)
      }
      case 'QUOTED': {
        this.take()
        if (this.peek().kind === 'FUZZY_SLOP') {
          // the slop of a phrase; quoted values are exact values, so it has no effect
          this.take()
        }
        const text = discardEscapeChar(token.image.slice(1, -1), this.input)
        return this.boost(this.fieldQuery(field, text, true))
      }
      default:
        throw this.unexpected(token)
    }
  }

  /** The value of a range: `*` is open, quotes are removed, escapes are discarded. */
  private rangePart(): string | null {
    const token = this.take()
    if (token.kind === 'RANGE_QUOTED') {
      return discardEscapeChar(token.image.slice(1, -1), this.input)
    }
    if (token.kind === 'RANGE_GOOP' || token.kind === 'RANGE_TO') {
      return token.image === '*' ? null : discardEscapeChar(token.image, this.input)
    }
    throw this.unexpected(token)
  }

  /** `QueryParserBase.handleBareTokenQuery`. */
  private bareTokenQuery(field: string, kind: TokenKind, image: string, fuzzy: boolean): LuceneQuery | null {
    const termImage = discardEscapeChar(image, this.input)
    if (kind === 'STAR' || kind === 'WILDTERM') {
      if (field === '*' && image === '*') {
        return { type: 'matchAll' }
      }
      // escapes stay in the text of a wildcard query, they are interpreted by the wildcard
      return { type: 'wildcard', field, text: image }
    }
    if (kind === 'PREFIXTERM') {
      return { type: 'prefix', field, text: discardEscapeChar(image.slice(0, -1), this.input) }
    }
    if (kind === 'REGEXPTERM') {
      return { type: 'unsupported', kind: 'RegexpQuery', description: `${field}:${image}` }
    }
    if (fuzzy) {
      return { type: 'unsupported', kind: 'FuzzyQuery', description: `${field}:${termImage}~2` }
    }
    return this.fieldQuery(field, termImage, false)
  }

  /** `MongoCampLuceneQueryParser.getFieldQuery`. */
  private fieldQuery(field: string, text: string, quoted: boolean): LuceneQuery | null {
    if (field === ExistsField) {
      return { type: 'exists', field: text }
    }
    const match = quoted ? null : comparison.exec(text)
    if (match) {
      const [, operator, bound] = match as unknown as [string, string, string]
      switch (operator) {
        case '>': return { type: 'range', field, lower: bound, upper: null, includeLower: false, includeUpper: true }
        case '>=': return { type: 'range', field, lower: bound, upper: null, includeLower: true, includeUpper: true }
        case '<': return { type: 'range', field, lower: null, upper: bound, includeLower: true, includeUpper: false }
        default: return { type: 'range', field, lower: null, upper: bound, includeLower: true, includeUpper: true }
      }
    }
    if (quoted) {
      // 2.1.0: an exact value, also with `*` (escaped like in termQuery); it matches the converted value or the text
      return { type: 'term', field, text: text.includes('*') ? escapeChars(text, '\\*?') : text, quoted: true }
    }
    // QueryBuilder.createFieldQuery: no term is no query, one term a term query, several terms optional term queries
    const terms = tokenize(text).map(token => this.termQuery(field, token.term))
    if (terms.length === 0) {
      return null
    }
    if (terms.length === 1) {
      return terms[0]!
    }
    return { type: 'boolean', clauses: terms.map(query => ({ occur: 'SHOULD' as const, query })) }
  }

  /** `MongoCampLuceneQueryParser.newTermQuery`: a `*` in a term is escaped, it is no wildcard. */
  private termQuery(field: string, text: string): LuceneQuery {
    return { type: 'term', field, text: text.includes('*') ? escapeChars(text, '\\*?') : text }
  }
}

/** Parses a Lucene query string; terms without a field use `defaultField`. */
export function parseLuceneQuery(input: string, defaultField: string): LuceneQuery {
  return new Parser(input, defaultField).parseTopLevel()
}
