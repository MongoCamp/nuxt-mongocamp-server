import { Decimal128, Double, Int32, Long } from 'mongodb'

// JSON.rawJSON (TC39 "JSON.parse source text access", Node >= 21) is not in the TypeScript lib yet; typed here, not as a global
// augmentation, so that every program that compiles these sources (the module's typecheck too) knows it
const { rawJSON } = JSON as JSON & { rawJSON: (text: string) => unknown }

/** The JSON text of an exact number, e.g. a 64 bit integer that a JavaScript number cannot hold. */
export function rawNumber(text: string): unknown {
  return rawJSON(text)
}

const maxLong = 9_223_372_036_854_775_807n
const minLong = -9_223_372_036_854_775_808n

export function isLongRange(value: bigint): boolean {
  return value >= minLong && value <= maxLong
}

/** A number of a request (plain, bigint or BSON wrapper) as JavaScript number, undefined for anything else. */
export function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'bigint') {
    return Number(value)
  }
  if (value instanceof Long) {
    return value.toNumber()
  }
  if (value instanceof Int32 || value instanceof Double) {
    return value.valueOf()
  }
  if (value instanceof Decimal128) {
    return Number(value.toString())
  }
  return undefined
}

/** A whole number of a request as bigint (exact for 64 bit), undefined for anything that is not a whole number. */
export function integerValue(value: unknown): bigint | undefined {
  if (typeof value === 'bigint') {
    return value
  }
  if (value instanceof Long) {
    return value.toBigInt()
  }
  const number = numberValue(value)
  return number !== undefined && Number.isInteger(number) ? BigInt(number) : undefined
}

/**
 * `java.lang.Double.toString`: the shortest digits that identify the value, plain for 1e-3 <= |d| < 1e7 (always with a fraction:
 * `2.0`), otherwise computerized scientific notation (`1.0E10`, `1.5E-5`).
 */
export function javaDoubleString(value: number): string {
  if (Number.isNaN(value)) {
    return 'NaN'
  }
  if (!Number.isFinite(value)) {
    return value > 0 ? 'Infinity' : '-Infinity'
  }
  if (value === 0) {
    return Object.is(value, -0) ? '-0.0' : '0.0'
  }
  const sign = value < 0 ? '-' : ''
  const absolute = Math.abs(value)
  // shortest round-trip digits and the decimal exponent from JavaScript's own formatting
  const [mantissa, exponentText] = absolute.toExponential().split('e') as [string, string]
  const digits = mantissa.replace('.', '')
  const exponent = Number(exponentText)
  if (absolute >= 1e-3 && absolute < 1e7) {
    if (exponent >= 0) {
      const integerPart = digits.slice(0, exponent + 1).padEnd(exponent + 1, '0')
      const fraction = digits.slice(exponent + 1)
      return `${sign}${integerPart}.${fraction === '' ? '0' : fraction}`
    }
    return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`
  }
  const fraction = digits.slice(1)
  return `${sign}${digits[0]}.${fraction === '' ? '0' : fraction}E${exponent}`
}
