/**
 * The analyzer of the Scala driver (`MongoCampLuceneAnalyzer` with `MongoCampTokenizer`): values are split only at whitespace, so email
 * addresses and dates with offsets stay one term; leading and trailing single quotes of a term are removed; terms longer than
 * `maxTokenLength` are split into chunks. Terms are not lower cased.
 */

export interface Token {
  term: string
  start: number
  end: number
}

// java.lang.Character.isWhitespace: the space separators without the non-breaking ones, and the ASCII control whitespace
// (the information separators U+001C to U+001F are whitespace for Java)
// eslint-disable-next-line no-control-regex
const javaWhitespace = /[\t\n\v\f\r\u001C-\u001F \u1680\u2000-\u2006\u2008-\u200A\u2028\u2029\u205F\u3000]/

export function isJavaWhitespace(char: string): boolean {
  return javaWhitespace.test(char)
}

export const DefaultMaxTokenLength = 255

export function tokenize(text: string, maxTokenLength = DefaultMaxTokenLength): Token[] {
  const tokens: Token[] = []
  let index = 0
  while (index < text.length) {
    while (index < text.length && isJavaWhitespace(text[index]!)) {
      index += 1
    }
    if (index >= text.length) {
      break
    }
    const start = index
    while (index < text.length && !isJavaWhitespace(text[index]!) && index - start < maxTokenLength) {
      index += 1
    }
    let termStart = start
    let termEnd = index
    while (termStart < termEnd && text[termStart] === '\'') {
      termStart += 1
    }
    while (termEnd > termStart && text[termEnd - 1] === '\'') {
      termEnd -= 1
    }
    if (termStart < termEnd) {
      tokens.push({ term: text.slice(termStart, termEnd), start: termStart, end: termEnd })
    }
  }
  return tokens
}
