import { Long } from 'mongodb'
import { javaDoubleString } from '../bson/numbers'

/**
 * The value of a term (`LuceneQueryConverter.checkAndConvertValue`): a number or boolean if the text is exactly how the JVM writes it
 * (`5`, `2.5`, `true`, but not `05`, `+5`, `5.0`→ that is the double 5, `TRUE`), else a date if it parses as one, else the text.
 * Dates without a time zone offset are read in the time zone of the process (the default time zone of the JVM in the Scala server).
 */
export function convertTermValue(text: string): unknown {
  if (text.trim() !== '') {
    const double = Number(text)
    if ((!Number.isNaN(double) || text === 'NaN') && javaDoubleString(double) === text) {
      return double
    }
  }
  if (/^-?(?:0|[1-9]\d*)$/.test(text)) {
    const integer = BigInt(text)
    if (integer >= -9_223_372_036_854_775_808n && integer <= 9_223_372_036_854_775_807n) {
      return Number.isSafeInteger(Number(integer)) ? Number(integer) : Long.fromBigInt(integer)
    }
  }
  if (text === 'true' || text === 'false') {
    return text === 'true'
  }
  return parseDate(text) ?? text
}

interface DateFields {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  millis: number
  /** Offset in minutes; undefined for the local time zone. */
  offset?: number
}

function daysInMonth(year: number, month: number): number {
  const date = new Date(0)
  date.setUTCFullYear(year, month, 0)
  return date.getUTCDate()
}

function isLeapYear(year: number): boolean {
  return daysInMonth(year, 2) === 29
}

function validFields(fields: DateFields): boolean {
  return fields.month >= 1 && fields.month <= 12
    && fields.day >= 1 && fields.day <= daysInMonth(fields.year, fields.month)
    && fields.hour >= 0 && fields.hour <= 23
    && fields.minute >= 0 && fields.minute <= 59
    && fields.second >= 0 && fields.second <= 59
}

function toDate(fields: DateFields): Date | undefined {
  if (!validFields(fields)) {
    return undefined
  }
  const date = new Date(0)
  if (fields.offset !== undefined) {
    date.setUTCFullYear(fields.year, fields.month - 1, fields.day)
    date.setUTCHours(fields.hour, fields.minute, fields.second, fields.millis)
    date.setTime(date.getTime() - fields.offset * 60_000)
  }
  else {
    date.setFullYear(fields.year, fields.month - 1, fields.day)
    date.setHours(fields.hour, fields.minute, fields.second, fields.millis)
    // a local time that does not exist (the gap of a daylight saving change) is no date, like in Joda
    if (date.getHours() !== fields.hour || date.getMinutes() !== fields.minute) {
      return undefined
    }
  }
  return Number.isNaN(date.getTime()) ? undefined : date
}

/** Reads digits at the cursor (between `min` and `max` of them), undefined if there are fewer. */
class Cursor {
  constructor(readonly text: string, public position = 0) {}

  get done(): boolean {
    return this.position >= this.text.length
  }

  peek(): string | undefined {
    return this.text[this.position]
  }

  accept(char: string): boolean {
    if (this.text[this.position] === char) {
      this.position += 1
      return true
    }
    return false
  }

  digits(min: number, max: number): string | undefined {
    let end = this.position
    while (end < this.text.length && end - this.position < max && this.text[end]! >= '0' && this.text[end]! <= '9') {
      end += 1
    }
    if (end - this.position < min) {
      return undefined
    }
    const value = this.text.slice(this.position, end)
    this.position = end
    return value
  }

  number(min: number, max: number): number | undefined {
    const value = this.digits(min, max)
    return value === undefined ? undefined : Number(value)
  }

  signedNumber(max: number): number | undefined {
    const start = this.position
    const sign = this.accept('-') ? -1 : (this.accept('+'), 1)
    const value = this.number(1, max)
    if (value === undefined) {
      this.position = start
      return undefined
    }
    return sign * value
  }
}

interface DateElement {
  year: number
  month: number
  day: number
  end: number
}

function standardDate(text: string): DateElement | undefined {
  const cursor = new Cursor(text)
  const year = cursor.signedNumber(9)
  if (year === undefined) {
    return undefined
  }
  let month = 1
  let day = 1
  const afterYear = cursor.position
  if (cursor.accept('-')) {
    const parsedMonth = cursor.number(1, 2)
    if (parsedMonth === undefined) {
      cursor.position = afterYear
    }
    else {
      month = parsedMonth
      const afterMonth = cursor.position
      if (cursor.accept('-')) {
        const parsedDay = cursor.number(1, 2)
        if (parsedDay === undefined) {
          cursor.position = afterMonth
        }
        else {
          day = parsedDay
        }
      }
    }
  }
  return { year, month, day, end: cursor.position }
}

function ordinalDate(text: string): DateElement | undefined {
  const cursor = new Cursor(text)
  const year = cursor.signedNumber(9)
  if (year === undefined) {
    return undefined
  }
  const afterYear = cursor.position
  if (cursor.accept('-')) {
    const dayOfYear = cursor.number(1, 3)
    if (dayOfYear !== undefined) {
      if (dayOfYear < 1 || dayOfYear > (isLeapYear(year) ? 366 : 365)) {
        return { year, month: 0, day: 0, end: cursor.position }
      }
      const date = new Date(0)
      date.setUTCFullYear(year, 0, dayOfYear)
      return { year, month: date.getUTCMonth() + 1, day: date.getUTCDate(), end: cursor.position }
    }
    cursor.position = afterYear
  }
  return { year, month: 1, day: 1, end: cursor.position }
}

function weekDate(text: string): DateElement | undefined {
  const cursor = new Cursor(text)
  const weekYear = cursor.signedNumber(9)
  if (weekYear === undefined || !cursor.accept('-') || !cursor.accept('W')) {
    return undefined
  }
  const week = cursor.number(1, 2)
  if (week === undefined) {
    return undefined
  }
  // without a day the day of the week of the base date (1970-01-01, a Thursday) is kept, as in Joda
  let dayOfWeek = 4
  const afterWeek = cursor.position
  if (cursor.accept('-')) {
    const parsed = cursor.number(1, 1)
    if (parsed === undefined) {
      cursor.position = afterWeek
    }
    else {
      dayOfWeek = parsed
    }
  }
  const january4 = new Date(0)
  january4.setUTCFullYear(weekYear, 0, 4)
  const mondayOfWeek1 = january4.getTime() - ((january4.getUTCDay() + 6) % 7) * 86_400_000
  const nextJanuary4 = new Date(0)
  nextJanuary4.setUTCFullYear(weekYear + 1, 0, 4)
  const weeksInYear = Math.round((nextJanuary4.getTime() - ((nextJanuary4.getUTCDay() + 6) % 7) * 86_400_000 - mondayOfWeek1) / (7 * 86_400_000))
  if (week < 1 || week > weeksInYear || dayOfWeek < 1 || dayOfWeek > 7) {
    return { year: weekYear, month: 0, day: 0, end: cursor.position }
  }
  const date = new Date(mondayOfWeek1 + ((week - 1) * 7 + dayOfWeek - 1) * 86_400_000)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), end: cursor.position }
}

/** `fraction = ('.' | ',') digit+` as part of `unitMillis`. */
function fraction(cursor: Cursor, unitMillis: number): number | undefined {
  const start = cursor.position
  if (!cursor.accept('.') && !cursor.accept(',')) {
    return undefined
  }
  const digits = cursor.digits(1, 9)
  if (digits === undefined) {
    cursor.position = start
    return undefined
  }
  return Math.floor(Number(`0.${digits}`) * unitMillis)
}

/** `time-element = HH [minute-element] | [fraction]`, as milliseconds of the day; undefined if there is no hour. */
function timeElement(cursor: Cursor): { hour: number, minute: number, second: number, millis: number } | undefined {
  const hour = cursor.number(1, 2)
  if (hour === undefined) {
    return undefined
  }
  const time = { hour, minute: 0, second: 0, millis: 0 }
  const afterHour = cursor.position
  if (cursor.accept(':')) {
    const minute = cursor.number(1, 2)
    if (minute === undefined) {
      cursor.position = afterHour
      return time
    }
    time.minute = minute
    const afterMinute = cursor.position
    if (cursor.accept(':')) {
      const second = cursor.number(1, 2)
      if (second === undefined) {
        cursor.position = afterMinute
        return time
      }
      time.second = second
      time.millis = fraction(cursor, 1000) ?? 0
      return time
    }
    const minuteFraction = fraction(cursor, 60_000)
    if (minuteFraction !== undefined) {
      time.second = Math.floor(minuteFraction / 1000)
      time.millis = minuteFraction % 1000
    }
    return time
  }
  const hourFraction = fraction(cursor, 3_600_000)
  if (hourFraction !== undefined) {
    time.minute = Math.floor(hourFraction / 60_000)
    time.second = Math.floor((hourFraction % 60_000) / 1000)
    time.millis = hourFraction % 1000
  }
  return time
}

/** `offset = 'Z' | (('+' | '-') HH [':' mm [':' ss [('.' | ',') SSS]]])`, also without the separators; minutes east of UTC. */
function offset(cursor: Cursor): number | undefined {
  const char = cursor.peek()
  if (char === 'Z' || char === 'z') {
    cursor.position += 1
    return 0
  }
  if (char !== '+' && char !== '-') {
    return undefined
  }
  const start = cursor.position
  cursor.position += 1
  const hours = cursor.number(2, 2)
  if (hours === undefined || hours > 23) {
    cursor.position = start
    return undefined
  }
  let minutes = 0
  const separator = cursor.accept(':')
  const parsedMinutes = cursor.number(2, 2)
  if (parsedMinutes !== undefined) {
    if (parsedMinutes > 59) {
      cursor.position = start
      return undefined
    }
    minutes = parsedMinutes
    const afterMinutes = cursor.position
    if (separator ? cursor.accept(':') : true) {
      if (cursor.number(2, 2) === undefined) {
        cursor.position = afterMinutes
      }
      else {
        const afterSeconds = cursor.position
        if ((separator ? cursor.accept('.') || cursor.accept(',') : true) && cursor.number(3, 3) === undefined) {
          cursor.position = afterSeconds
        }
      }
    }
  }
  else if (separator) {
    cursor.position -= 1
  }
  return (char === '-' ? -1 : 1) * (hours * 60 + minutes)
}

/**
 * Joda's `ISODateTimeFormat.dateTimeParser` (what `new DateTime(String, zone)` reads):
 * `time | date-opt-time` with `date-element = std | ordinal | week` (the alternative that reads the most wins) and an optional
 * `'T' [time-element] [offset]`. The whole text has to be read.
 */
function parseJodaIso(text: string): Date | undefined {
  const cursor = new Cursor(text)
  let date: DateElement
  if (text.startsWith('T')) {
    date = { year: 1970, month: 1, day: 1, end: 0 }
  }
  else {
    const alternatives = [standardDate(text), ordinalDate(text), weekDate(text)].filter((element): element is DateElement => element !== undefined)
    if (alternatives.length === 0) {
      return undefined
    }
    date = alternatives.reduce((best, element) => (element.end > best.end ? element : best))
    cursor.position = date.end
  }
  let time = { hour: 0, minute: 0, second: 0, millis: 0 }
  let zone: number | undefined
  if (cursor.accept('T')) {
    const parsed = timeElement(cursor)
    if (parsed) {
      time = parsed
    }
    else if (text.startsWith('T')) {
      return undefined
    }
    zone = offset(cursor)
  }
  if (!cursor.done) {
    return undefined
  }
  return toDate({ ...date, ...time, offset: zone })
}

/** The `SimpleDateFormat` patterns of `LuceneQueryConverter.datePatterns`, in their order. */
const datePatterns = [
  'yyyyMMdd\'T\'HHmmssSSSZ',
  'yyyyMMdd\'T\'HHmmssSSS\'Z\'',
  'yyyyMMdd\'T\'HHmmssZ',
  'yyyyMMdd\'T\'HHmmss\'Z\'',
  'yyyyMMdd\'T\'HHmmZ',
  'yyyyMMdd\'T\'HHmm\'Z\'',
  'yyyyMMdd\'T\'HHmmssSSS',
  'yyyyMMdd\'T\'HHmmss',
  'yyyyMMdd\'T\'HHmm',
  'yyyy-MM-dd\'T\'HH:mm:ss.SSSZZ',
  'yyyy-MM-dd\'T\'HH:mm:ssZZ',
  'yyyy-MM-dd\'T\'HH:mmZZ',
  'yyyy-MM-dd\'T\'HH:mm:ss.SSS',
  'yyyy-MM-dd\'T\'HH:mm:ss',
  'yyyy-MM-dd\'T\'HH:mm',
]

const patternFields: Array<[string, string]> = [
  ['yyyy', '(?<year>\\d{4})'],
  ['MM', '(?<month>\\d{2})'],
  ['dd', '(?<day>\\d{2})'],
  ['HH', '(?<hour>\\d{2})'],
  ['mm', '(?<minute>\\d{2})'],
  ['ss', '(?<second>\\d{2})'],
  ['SSS', '(?<millis>\\d{3})'],
  ['\'Z\'', '(?<utc>Z)'],
  ['\'T\'', 'T'],
  ['ZZ', '(?<offset>[+-]\\d{4})'],
  ['Z', '(?<offset>[+-]\\d{4})'],
  ['.', '\\.'],
]

/**
 * A `SimpleDateFormat` pattern as regular expression (not lenient, the whole text, every field with the width of the pattern, which is
 * what the driver checks by formatting the date again); `Z` is an RFC 822 offset (`+0200`), `'Z'` the literal `Z` for UTC.
 */
function compilePattern(pattern: string): RegExp {
  let source = ''
  let rest = pattern
  while (rest !== '') {
    const field = patternFields.find(([token]) => rest.startsWith(token))
    if (field) {
      source += field[1]
      rest = rest.slice(field[0].length)
    }
    else {
      source += rest[0]
      rest = rest.slice(1)
    }
  }
  return new RegExp(`^${source}$`)
}

const compiledPatterns = datePatterns.map(compilePattern)

function parseSimplePatterns(text: string): Date | undefined {
  for (const pattern of compiledPatterns) {
    const groups = pattern.exec(text)?.groups
    if (!groups) {
      continue
    }
    let zone: number | undefined
    if (groups.utc) {
      zone = 0
    }
    else if (groups.offset) {
      const minutes = Number(groups.offset.slice(3, 5))
      if (minutes > 59) {
        continue
      }
      zone = (groups.offset[0] === '-' ? -1 : 1) * (Number(groups.offset.slice(1, 3)) * 60 + minutes)
    }
    const date = toDate({
      year: Number(groups.year),
      month: Number(groups.month),
      day: Number(groups.day),
      hour: Number(groups.hour),
      minute: Number(groups.minute),
      second: Number(groups.second ?? 0),
      millis: Number(groups.millis ?? 0),
      offset: zone,
    })
    if (date) {
      return date
    }
  }
  return undefined
}

/** `LuceneQueryConverter.parseDate`: Joda's ISO parser first, then the patterns of the driver. */
export function parseDate(text: string): Date | undefined {
  return parseJodaIso(text) ?? parseSimplePatterns(text)
}
