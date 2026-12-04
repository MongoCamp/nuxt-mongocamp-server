/**
 * A string is a date if it is a full ISO-8601 instant (`IsoInstant.scala`): date, time with seconds, an optional fraction of a second
 * (up to 9 digits) and `Z` or an offset. Strings without a time or a zone (`2024-06-15`, `2024-06-15T12:00:00`) are not dates.
 */
const instantPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/

export function parseIsoInstant(value: string): Date | undefined {
  // 3.0.0: the cheap checks first, every text of an answer passes here (`T` after the date)
  if (value.length < 20 || value.length > 35 || value.charCodeAt(10) !== 84) {
    return undefined
  }
  const match = instantPattern.exec(value)
  if (!match) {
    return undefined
  }
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number]
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) {
    return undefined
  }
  // a day that the month does not have (2024-02-30) is no date, like for OffsetDateTime.parse
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day > daysInMonth) {
    return undefined
  }
  // the fraction is cut to milliseconds (Instant.toEpochMilli)
  const millis = Number((match[7] ?? '').padEnd(3, '0').slice(0, 3))
  let offsetMinutes = 0
  if (match[8] !== 'Z') {
    const offsetHours = Number(match[10])
    const offsetMins = Number(match[11])
    if (offsetHours > 18 || offsetMins > 59 || (offsetHours === 18 && offsetMins > 0)) {
      return undefined
    }
    offsetMinutes = (match[9] === '-' ? -1 : 1) * (offsetHours * 60 + offsetMins)
  }
  const utc = new Date(0)
  utc.setUTCFullYear(year, month - 1, day)
  utc.setUTCHours(hour, minute, second, millis)
  return new Date(utc.getTime() - offsetMinutes * 60_000)
}

/**
 * Writes a date like `java.time.Instant.toString` / `DateTimeFormatter.ISO_INSTANT`: UTC, milliseconds only when they are not zero.
 */
export function instantString(date: Date): string {
  const text = date.toISOString()
  return text.endsWith('.000Z') ? `${text.slice(0, -5)}Z` : text
}
