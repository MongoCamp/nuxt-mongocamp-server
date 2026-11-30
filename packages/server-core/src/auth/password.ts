import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

/**
 * Password hashes. Since 2.0.0 passwords are stored as `scrypt$<N>$<r>$<p>$<salt>$<hash>` (base64, `node:crypto`). A value without a
 * prefix is the hash of the Scala server (SHA-256 hex, no salt); it is still accepted and replaced by the new format at the next login.
 */

export interface PasswordHash {
  algorithm: 'sha256' | 'scrypt'
  value: string
}

const Prefix = 'scrypt'
const Cost = 16_384
const BlockSize = 8
const Parallelization = 1
const KeyLength = 32
const SaltLength = 16

/** The hash of the Scala server (`AuthHolder.encryptPassword`): SHA-256, lower case hex, no salt. */
export function legacyPasswordHash(password: string): string {
  return createHash('sha256').update(password, 'utf8').digest('hex')
}

export function parsePasswordHash(stored: string): PasswordHash {
  return stored.startsWith(`${Prefix}$`) ? { algorithm: 'scrypt', value: stored } : { algorithm: 'sha256', value: stored }
}

function derive(password: string, salt: Buffer, cost: number, blockSize: number, parallelization: number, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // maxmem: 128 * N * r with room, the default (32 MB) is just enough for N=16384, r=8
    scrypt(password, salt, keyLength, { N: cost, r: blockSize, p: parallelization, maxmem: 256 * cost * blockSize }, (error, key) => {
      if (error) {
        reject(error)
      }
      else {
        resolve(key)
      }
    })
  })
}

/** A new salted hash of the password. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SaltLength)
  const key = await derive(password, salt, Cost, BlockSize, Parallelization, KeyLength)
  return [Prefix, Cost, BlockSize, Parallelization, salt.toString('base64'), key.toString('base64')].join('$')
}

function equalBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Compares two secrets (an api key, a token) in constant time (2.5.0): both are hashed first, so neither their content nor their length
 * shows in the time of the comparison.
 */
export function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
}

/**
 * Whether the password fits the stored hash; `upgrade` is true for a correct password with a hash of the old format, which the caller
 * replaces with `hashPassword`. A stored value that cannot be read never fits.
 */
export async function verifyPassword(password: string, stored: string): Promise<{ valid: boolean, upgrade: boolean }> {
  const hash = parsePasswordHash(stored)
  if (hash.algorithm === 'sha256') {
    const valid = equalBytes(Buffer.from(legacyPasswordHash(password), 'utf8'), Buffer.from(stored.toLowerCase(), 'utf8'))
    return { valid, upgrade: valid }
  }
  const [, cost, blockSize, parallelization, salt, key] = hash.value.split('$')
  const numbers = [cost, blockSize, parallelization].map(Number)
  if (numbers.some(value => !Number.isSafeInteger(value) || value <= 0) || !salt || !key) {
    return { valid: false, upgrade: false }
  }
  const expected = Buffer.from(key, 'base64')
  const actual = await derive(password, Buffer.from(salt, 'base64'), numbers[0]!, numbers[1]!, numbers[2]!, expected.length)
  // a hash with weaker parameters than today's is renewed too
  return { valid: equalBytes(actual, expected), upgrade: equalBytes(actual, expected) && numbers[0]! < Cost }
}

let dummyHash: Promise<string> | undefined

/** The work of a verification without a user, so that the answer time does not tell whether a user exists. */
export async function verifyNothing(password: string): Promise<void> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'))
  await verifyPassword(password, await dummyHash)
}
