import { EJSON } from 'bson'

/** A value of the BSON library (`ObjectId`, `Decimal128`, `Long`, `Binary`, ...): every one has `_bsontype`. */
export function isBsonValue(value: unknown): value is { _bsontype: string } {
  return value !== null && typeof value === 'object' && '_bsontype' in value
}

/** The payload form of a BSON value (canonical Extended JSON), `false` for any other value (the reducer does not apply). */
export function reduceBson(value: unknown): unknown {
  return isBsonValue(value) && EJSON.serialize({ value }, { relaxed: false }).value
}

/** The BSON value of its payload form. */
export function reviveBson(value: unknown): unknown {
  return EJSON.deserialize({ value }, { relaxed: false }).value
}
