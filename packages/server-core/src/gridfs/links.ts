import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Collection } from 'mongodb'
import { ObjectId } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import { parseDuration } from '../config/duration'
import type { MongocampContext } from '../context'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import type { Bucket } from './files'

/**
 * Signed, expiring file links (2.11.0): `POST …/files/{id}/link` answers `/files/signed/<token>`, a download without a token of the user
 * (an `<img src>`, a mail) until it expires. The token carries the bucket, the file id, the expiry and an optional image variant, signed
 * with HMAC-SHA256 by a key derived from `AUTH_SECRET` for this purpose only. Every link of a bucket is revoked at once by a new salt of the
 * bucket (`DELETE /mongodb/buckets/{bucketName}/links`), stored in `<AUTH_PREFIX>file_links`. A changed token answers 403, an expired one
 * 410.
 */

export const FileLinksCollection = 'file_links'
export const SignedFilesPath = '/files/signed'
export const DefaultLinkSeconds = 3600

export interface LinkPayload {
  /** The bucket as the routes name it. */
  b: string
  /** The id of the file (hex). */
  id: string
  /** Expiry in seconds since the epoch. */
  exp: number
  /** The image variant (`w=320&format=webp`, 2.11.0 phase 9). */
  v?: string
}

interface SaltDocument {
  _id: string
  salt: string
  rotatedAt: Date
}

function linkKey(secret: string): Buffer {
  return createHmac('sha256', secret).update('mongocamp:file-links:v1').digest()
}

function saltsOf(context: Pick<MongocampContext, 'database'>): Collection<SaltDocument> {
  return context.database.db().collection<SaltDocument>(context.database.internalCollectionName(FileLinksCollection))
}

/** The key of a bucket in the salts: `database:name`. */
function saltKey(bucket: Bucket): string {
  return `${bucket.db.databaseName}:${bucket.name}`
}

async function saltOf(context: Pick<MongocampContext, 'database'>, bucket: Bucket): Promise<string> {
  return (await saltsOf(context).findOne({ _id: saltKey(bucket) }))?.salt ?? ''
}

function signature(context: Pick<MongocampContext, 'config'>, payload: string, salt: string): Buffer {
  return createHmac('sha256', linkKey(context.config.string(ConfigKeys.AuthSecret))).update(`${payload}.${salt}`).digest()
}

/** The lifetime of a link in seconds: a number of seconds or a duration (`1h`); at most `FILE_LINK_MAX_DURATION`. */
export function linkSeconds(context: Pick<MongocampContext, 'config'>, value: unknown): number {
  const max = Math.floor(context.config.number(ConfigKeys.FileLinkMaxDuration) / 1000)
  let seconds = DefaultLinkSeconds
  if (typeof value === 'number') {
    seconds = value
  }
  else if (typeof value === 'string' && value.trim() !== '') {
    const millis = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : parseDuration(value)
    if (millis === undefined) {
      throw MongocampError.decodeFailure('field expiresIn', 'seconds or a duration like 1h')
    }
    seconds = millis / 1000
  }
  else if (value !== undefined && value !== null) {
    throw MongocampError.decodeFailure('field expiresIn', 'seconds or a duration like 1h')
  }
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw MongocampError.badRequest('expiresIn must be positive')
  }
  if (seconds > max) {
    throw MongocampError.badRequest(`expiresIn is longer than FILE_LINK_MAX_DURATION (${max} seconds)`)
  }
  return Math.floor(seconds)
}

/** A signed token for a file. */
export async function createLink(context: Pick<MongocampContext, 'config' | 'database'>, bucket: Bucket, bucketName: string, fileId: ObjectId, seconds: number, variant?: string): Promise<{ token: string, url: string, expiresAt: Date }> {
  const exp = Math.floor(Date.now() / 1000) + seconds
  const payload: LinkPayload = { b: bucketName, id: fileId.toHexString(), exp, ...(variant !== undefined && variant !== '' ? { v: variant } : {}) }
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const token = `${encoded}.${signature(context, encoded, await saltOf(context, bucket)).toString('base64url')}`
  return { token, url: `${SignedFilesPath}/${token}`, expiresAt: new Date(exp * 1000) }
}

/** The payload of a valid token: 403 for a changed or revoked token, 410 for an expired one. */
export async function verifyLink(context: Pick<MongocampContext, 'config' | 'database'>, token: string, bucketOf: (name: string) => Bucket): Promise<LinkPayload & { fileId: ObjectId, bucket: Bucket }> {
  const invalid = () => new MongocampError('the file link is not valid', 403, ErrorCodes.invalidFileLink)
  const [encoded, signed, ...rest] = token.split('.')
  if (encoded === undefined || signed === undefined || rest.length > 0 || !/^[\w-]+$/.test(encoded) || !/^[\w-]+$/.test(signed)) {
    throw invalid()
  }
  let payload: LinkPayload
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as LinkPayload
  }
  catch {
    throw invalid()
  }
  if (typeof payload?.b !== 'string' || typeof payload.id !== 'string' || !/^[0-9a-f]{24}$/.test(payload.id) || typeof payload.exp !== 'number' || (payload.v !== undefined && typeof payload.v !== 'string')) {
    throw invalid()
  }
  const bucket = bucketOf(payload.b)
  const expected = signature(context, encoded, await saltOf(context, bucket))
  const given = Buffer.from(signed, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw invalid()
  }
  // checked after the signature: an expired answer only for links this server issued
  if (payload.exp * 1000 < Date.now()) {
    throw new MongocampError('the file link has expired', 410, ErrorCodes.fileLinkExpired)
  }
  return { ...payload, fileId: new ObjectId(payload.id), bucket }
}

/** A new salt for the bucket: every link issued before stops working. */
export async function rotateLinkSalt(context: Pick<MongocampContext, 'database'>, bucket: Bucket): Promise<void> {
  await saltsOf(context).updateOne({ _id: saltKey(bucket) }, { $set: { salt: randomBytes(16).toString('base64url'), rotatedAt: new Date() } }, { upsert: true })
}
