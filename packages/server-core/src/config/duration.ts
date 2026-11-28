/**
 * Durations as the Scala server reads them (`scala.concurrent.duration.Duration`): `6h`, `60s`, `6 hours`, `100 millis`, `1.5 minutes`.
 * Values are kept in milliseconds inside the TypeScript server.
 */

const unitToMillis: Record<string, number> = {}

function registerUnit(millis: number, ...labels: string[]) {
  for (const label of labels) {
    unitToMillis[label] = millis
  }
}

registerUnit(86_400_000, 'd', 'day', 'days')
registerUnit(3_600_000, 'h', 'hr', 'hrs', 'hour', 'hours')
registerUnit(60_000, 'm', 'min', 'mins', 'minute', 'minutes')
registerUnit(1_000, 's', 'sec', 'secs', 'second', 'seconds')
registerUnit(1, 'ms', 'milli', 'millis', 'millisecond', 'milliseconds')
registerUnit(0.001, 'µs', 'us', 'micro', 'micros', 'microsecond', 'microseconds')
registerUnit(0.000_001, 'ns', 'nano', 'nanos', 'nanosecond', 'nanoseconds')

const durationPattern = /^\s*(\d+(?:\.\d+)?)\s*([a-zµ]+)\s*$/i

/** Parses a duration string to milliseconds, `undefined` if the string is no duration. */
export function parseDuration(value: string): number | undefined {
  const match = durationPattern.exec(value)
  if (!match) {
    return undefined
  }
  const factor = unitToMillis[match[2]!.toLowerCase()]
  if (factor === undefined) {
    return undefined
  }
  return Number(match[1]) * factor
}

const formatUnits: Array<[number, string]> = [
  [86_400_000, 'day'],
  [3_600_000, 'hour'],
  [60_000, 'minute'],
  [1_000, 'second'],
  [1, 'millisecond'],
]

/** Formats milliseconds like Scala's `Duration.toString` with the largest unit that divides the value (`6 hours`, `60 seconds`). */
export function formatDuration(millis: number): string {
  for (const [factor, unit] of formatUnits) {
    if (millis % factor === 0) {
      const amount = millis / factor
      return `${amount} ${unit}${amount === 1 ? '' : 's'}`
    }
  }
  return `${millis} milliseconds`
}
