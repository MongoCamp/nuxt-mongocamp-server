import { Long } from 'mongodb'
import { javaDoubleString } from '../bson/numbers'

/**
 * The value of a term (`LuceneQueryConverter.checkAndConvertValue`): a number or boolean if the text is exactly how the JVM writes it
 * (`5`, `2.5`, `true`, but not `05`, `+5`, `5.0`→ that is the double 5, `TRUE`), else a date if it is a full date (`parseDate`), else
 * the text. Dates without a time zone offset are read in `timeZone` (an IANA name, `FILTER_TIME_ZONE`, UTC by default since 2.0.0; 1.x
 * used the time zone of the process).
 */
export function convertTermValue(text: string, timeZone = 'UTC'): unknown {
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
  return parseDate(text, timeZone) ?? text
}

interface DateFields {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  millis: number
  /** Offset in minutes; undefined for the time zone of the filter. */
  offset?: number | undefined
}

function daysInMonth(year: number, month: number): number {
  const date = new Date(0)
  date.setUTCFullYear(year, month, 0)
  return date.getUTCDate()
}

function validFields(fields: DateFields): boolean {
  return fields.month >= 1 && fields.month <= 12
    && fields.day >= 1 && fields.day <= daysInMonth(fields.year, fields.month)
    && fields.hour >= 0 && fields.hour <= 23
    && fields.minute >= 0 && fields.minute <= 59
    && fields.second >= 0 && fields.second <= 59
}

/** The fields as if they were UTC, in epoch milliseconds (also for years below 100, which `Date.UTC` would move to 19xx). */
function utcMillis(fields: Omit<DateFields, 'offset'>): number {
  const date = new Date(0)
  date.setUTCFullYear(fields.year, fields.month - 1, fields.day)
  date.setUTCHours(fields.hour, fields.minute, fields.second, fields.millis)
  return date.getTime()
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let format = formatters.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      era: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
    formatters.set(timeZone, format)
  }
  return format
}

/** True for a time zone name that `Intl` knows (`UTC`, `Europe/Berlin`, `+02:00`). */
export function isTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone)
    return true
  }
  catch {
    return false
  }
}

/** The offset of the time zone at an instant, in milliseconds east of UTC (to the second: local mean times like +0:53:28 before 1893). */
function zoneOffset(timeZone: string, epochMillis: number): number {
  const seconds = Math.floor(epochMillis / 1000) * 1000
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(new Date(seconds)).map(part => [part.type, part.value]))
  const year = parts.era === 'BC' || parts.era === 'B' ? 1 - Number(parts.year) : Number(parts.year)
  const wall = utcMillis({ year, month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second), millis: 0 })
  return wall - seconds
}

/**
 * The instant of a wall-clock time in a time zone: the offsets around it are the candidates, one fits unless the time is in the gap of a
 * daylight saving change (no date, like in Joda); in the overlap the earlier instant wins (like Joda and JavaScript).
 */
function zonedMillis(fields: Omit<DateFields, 'offset'>, timeZone: string): number | undefined {
  const wall = utcMillis(fields)
  if (timeZone === 'UTC') {
    return wall
  }
  const offsets = new Set([zoneOffset(timeZone, wall - 86_400_000), zoneOffset(timeZone, wall), zoneOffset(timeZone, wall + 86_400_000)])
  const instants = [...offsets].map(offset => wall - offset).filter(instant => zoneOffset(timeZone, instant) + instant === wall)
  return instants.length === 0 ? undefined : Math.min(...instants)
}

function toDate(fields: DateFields, timeZone: string): Date | undefined {
  if (!validFields(fields)) {
    return undefined
  }
  const millis = fields.offset !== undefined ? utcMillis(fields) - fields.offset * 60_000 : zonedMillis(fields, timeZone)
  return millis === undefined || Number.isNaN(millis) ? undefined : new Date(millis)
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
 * Joda's `ISODateTimeFormat.dateTimeParser` (what `new DateTime(String, zone)` reads) for a text that starts with a full date (see
 * `parseDate`): `date-element ['T' [time-element] [offset]]`. The whole text has to be read.
 */
function parseJodaIso(text: string, timeZone: string): Date | undefined {
  const date = standardDate(text)
  if (!date) {
    return undefined
  }
  const cursor = new Cursor(text, date.end)
  let time = { hour: 0, minute: 0, second: 0, millis: 0 }
  let zone: number | undefined
  if (cursor.accept('T')) {
    time = timeElement(cursor) ?? time
    zone = offset(cursor)
  }
  if (!cursor.done) {
    return undefined
  }
  return toDate({ ...date, ...time, offset: zone }, timeZone)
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

function parseSimplePatterns(text: string, timeZone: string): Date | undefined {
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
    }, timeZone)
    if (date) {
      return date
    }
  }
  return undefined
}

/** A full calendar date with a four-digit year, optionally followed by a time: what the ISO parser may read since 2.0.0. */
const FullIsoDate = /^\d{4}-\d{2}-\d{2}(?:T.*)?$/

/**
 * A date of a term: a full ISO date (`2014-04-20`, `2014-04-20T10:00`, `2014-04-20T10:00:00+02:00`, read by Joda's ISO parser) or one of
 * the compact patterns of the driver (`20140420T100000Z`). Since 2.0.0 the partial forms of the ISO parser are no dates: years (`007`,
 * `+5`), year and month (`2014-04`), week (`2014-W16-7`) and ordinal dates (`2014-110`) and times without a date (`T10:00`) stay text.
 */
export function parseDate(text: string, timeZone = 'UTC'): Date | undefined {
  return (FullIsoDate.test(text) ? parseJodaIso(text, timeZone) : undefined) ?? parseSimplePatterns(text, timeZone)
}
