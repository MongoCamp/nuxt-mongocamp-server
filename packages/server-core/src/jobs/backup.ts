import { randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'
import type { Db, Document } from 'mongodb'
import { BSON, GridFSBucket } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { readOptions } from '../documents/query'
import { CoreVersion } from '../generated/core-version'
import { MongocampError } from '../http/errors'
import { withLock } from '../system/lock'

/**
 * Backups (2.11.0): the built-in job `mongocamp.BackupJob` (or `mongocamp backup`, `POST /system/backups`) writes collections — default
 * the declared ones and the internal `<AUTH_PREFIX>*` ones, or `BACKUP_COLLECTIONS` — as gzipped canonical Extended JSON (one document per
 * line, every BSON type kept) into the GridFS bucket `<AUTH_PREFIX>backups`, or into `BACKUP_DIRECTORY`. A manifest per backup keeps the
 * counts, the indexes and the validators. One instance runs it at a time (lock `backup`); the newest `BACKUP_RETENTION` backups are kept.
 *
 * A restore (`mongocamp restore <id>`) writes into a new database by default (`<database>_restore_<id>`); an existing collection with
 * documents is only replaced with `replace`.
 */

export const BackupJobClass = 'mongocamp.BackupJob'
export const BackupsBucket = 'backups'
export const ManifestName = 'manifest.json'

export interface BackupCollection {
  name: string
  count: number
  indexes: Document[]
  validator?: Document
  validationLevel?: string
  validationAction?: string
}

export interface BackupManifest {
  id: string
  createdAt: string
  database: string
  collections: BackupCollection[]
  coreVersion: string
}

/** Where the backups are kept: a GridFS bucket or a directory. */
interface BackupStorage {
  write: (id: string, name: string, data: Readable) => Promise<void>
  read: (id: string, name: string) => Promise<Readable>
  ids: () => Promise<string[]>
  remove: (id: string) => Promise<void>
}

function bucketStorage(db: Db, bucketName: string): BackupStorage {
  const bucket = new GridFSBucket(db, { bucketName })
  const filename = (id: string, name: string) => `${id}/${name}`
  return {
    write: (id, name, data) => pipeline(data, bucket.openUploadStream(filename(id, name), { metadata: { backupId: id } })),
    read: async (id, name) => {
      const file = await bucket.find({ filename: filename(id, name) }).limit(1).next()
      if (file === null) {
        throw MongocampError.notFound(`the backup ${id} has no ${name}`)
      }
      return bucket.openDownloadStream(file._id) as unknown as Readable
    },
    ids: async () => [...new Set((await bucket.find({}, { projection: { metadata: 1 } }).toArray()).map(file => String(file.metadata?.backupId ?? '')).filter(id => id !== ''))],
    remove: async (id) => {
      for (const file of await bucket.find({ 'metadata.backupId': id }).toArray()) {
        await bucket.delete(file._id)
      }
    },
  }
}

function directoryStorage(directory: string): BackupStorage {
  return {
    write: async (id, name, data) => {
      await mkdir(join(directory, id), { recursive: true })
      await pipeline(data, createWriteStream(join(directory, id, name)))
    },
    read: async (id, name) => {
      try {
        await readFile(join(directory, id, ManifestName))
      }
      catch {
        throw MongocampError.notFound(`there is no backup ${id}`)
      }
      return createReadStream(join(directory, id, name))
    },
    ids: async () => {
      try {
        return (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name)
      }
      catch {
        return []
      }
    },
    remove: id => rm(join(directory, id), { recursive: true, force: true }),
  }
}

function storageOf(context: MongocampContext): BackupStorage {
  const directory = context.config.optional(ConfigKeys.BackupDirectory)
  return directory !== undefined && directory !== '' ? directoryStorage(directory) : bucketStorage(context.database.db(), context.database.internalCollectionName(BackupsBucket))
}

/** The collections of a backup by default: the declared ones of the default database and the internal ones (not the backups themselves). */
async function defaultCollections(context: MongocampContext): Promise<string[]> {
  const db = context.database.db()
  const prefix = context.config.string(ConfigKeys.AuthPrefix)
  const backups = context.database.internalCollectionName(BackupsBucket)
  const existing = (await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray()).map(entry => entry.name)
  const declared = context.collections.all().filter(entry => entry.databaseName === db.databaseName).map(entry => entry.definition.name)
  return existing.filter(name => (declared.includes(name) || name.startsWith(prefix)) && !name.startsWith(`${backups}.`)).sort()
}

async function* lines(cursor: AsyncIterable<Document>, counted: { count: number }): AsyncGenerator<string> {
  for await (const document of cursor) {
    counted.count += 1
    yield `${BSON.EJSON.stringify(document, { relaxed: false })}\n`
  }
}

/** Writes a backup; undefined when another instance is writing one. */
export async function runBackup(context: MongocampContext, options: { collections?: string[] } = {}): Promise<BackupManifest | undefined> {
  const done = await withLock(context.database, 'backup', async () => {
    const db = context.database.db()
    const storage = storageOf(context)
    const configured = context.config.list(ConfigKeys.BackupCollections)
    const names = options.collections ?? (configured.length > 0 ? [...configured] : await defaultCollections(context))
    const createdAt = new Date()
    const id = `${createdAt.toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`
    const infos = new Map((await db.listCollections({}, { nameOnly: false }).toArray()).map(entry => [entry.name, entry as Document]))
    const collections: BackupCollection[] = []
    for (const name of names) {
      const info = infos.get(name)
      if (info === undefined || info.type === 'view') {
        continue
      }
      const counted = { count: 0 }
      const cursor = db.collection(name).find({}, readOptions)
      await storage.write(id, `${name}.ndjson.gz`, Readable.from(lines(cursor, counted)).pipe(createGzip()))
      const indexes = (await db.collection(name).listIndexes().toArray()).map(({ v: _v, ns: _ns, ...index }) => index)
      const opts = (info.options ?? {}) as Document
      collections.push({
        name,
        count: counted.count,
        indexes,
        ...(opts.validator !== undefined ? { validator: opts.validator as Document, validationLevel: String(opts.validationLevel ?? 'strict'), validationAction: String(opts.validationAction ?? 'error') } : {}),
      })
    }
    const manifest: BackupManifest = { id, createdAt: createdAt.toISOString(), database: db.databaseName, collections, coreVersion: CoreVersion.version }
    await storage.write(id, ManifestName, Readable.from([BSON.EJSON.stringify(manifest, { relaxed: false })]))
    // retention: the newest backups stay
    const keep = context.config.number(ConfigKeys.BackupRetention)
    if (keep > 0) {
      const ids = (await storage.ids()).sort().reverse()
      for (const old of ids.slice(keep)) {
        await storage.remove(old)
      }
    }
    context.logger.info(`[mongocamp] backup ${id}: ${collections.map(entry => `${entry.name} ${entry.count}`).join(', ')}`)
    return manifest
  }, { leaseMs: 120_000 })
  if (done === undefined) {
    context.logger.warn('[mongocamp] a backup is running in another instance (lock backup), skipped')
  }
  return done?.result
}

async function readText(stream: Readable): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk as Uint8Array))
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function readManifest(context: MongocampContext, id: string): Promise<BackupManifest> {
  if (!/^[\w-]+$/.test(id)) {
    throw MongocampError.notFound(`there is no backup ${id}`)
  }
  return BSON.EJSON.parse(await readText(await storageOf(context).read(id, ManifestName)), { relaxed: false }) as BackupManifest
}

/** The manifests of the stored backups, newest first. */
export async function listBackups(context: MongocampContext): Promise<BackupManifest[]> {
  const ids = (await storageOf(context).ids()).sort().reverse()
  const manifests = await Promise.all(ids.map(id => readManifest(context, id).catch(() => undefined)))
  return manifests.filter((manifest): manifest is BackupManifest => manifest !== undefined)
}

export interface RestoreOptions {
  /** Only these collections of the backup. */
  collections?: string[]
  /** The target database; default `<database>_restore_<id>`. */
  into?: string
  /** Replace collections that exist with documents (default: refused). */
  replace?: boolean
}

/** Restores a backup into a database (a new one by default): documents, validators, indexes; answers the target and the counts. */
export async function restoreBackup(context: MongocampContext, id: string, options: RestoreOptions = {}): Promise<{ database: string, collections: Array<{ name: string, count: number }> }> {
  const manifest = await readManifest(context, id)
  const target = context.database.db(options.into ?? `${manifest.database}_restore_${id.replace(/-/g, '_').slice(0, 30)}`)
  const storage = storageOf(context)
  const chosen = manifest.collections.filter(entry => options.collections === undefined || options.collections.includes(entry.name))
  const unknown = (options.collections ?? []).filter(name => !manifest.collections.some(entry => entry.name === name))
  if (unknown.length > 0) {
    throw MongocampError.badRequest(`the backup ${id} has no collection ${unknown.join(', ')}`)
  }
  const existing = new Set((await target.listCollections({}, { nameOnly: true }).toArray()).map(entry => entry.name))
  for (const entry of chosen) {
    if (existing.has(entry.name) && (await target.collection(entry.name).estimatedDocumentCount()) > 0 && options.replace !== true) {
      throw MongocampError.badRequest(`the collection ${target.databaseName}.${entry.name} has documents; restore into another database or replace it`)
    }
  }
  const restored: Array<{ name: string, count: number }> = []
  for (const entry of chosen) {
    if (existing.has(entry.name)) {
      await target.collection(entry.name).drop()
    }
    await target.createCollection(entry.name, entry.validator !== undefined ? { validator: entry.validator, validationLevel: entry.validationLevel as 'strict', validationAction: entry.validationAction as 'error' } : {})
    const collection = target.collection(entry.name)
    const reader = createInterface({ input: (await storage.read(id, `${entry.name}.ndjson.gz`)).pipe(createGunzip()), crlfDelay: Infinity })
    let batch: Document[] = []
    let count = 0
    for await (const line of reader) {
      if (line.trim() === '') {
        continue
      }
      batch.push(BSON.EJSON.parse(line, { relaxed: false }) as Document)
      if (batch.length >= 1000) {
        // the backup was valid when it was written; the validator may be stricter by now
        await collection.insertMany(batch, { ordered: true, bypassDocumentValidation: true })
        count += batch.length
        batch = []
      }
    }
    if (batch.length > 0) {
      await collection.insertMany(batch, { ordered: true, bypassDocumentValidation: true })
      count += batch.length
    }
    const indexes = entry.indexes.filter(index => index.name !== '_id_')
    if (indexes.length > 0) {
      await collection.createIndexes(indexes.map(({ key, ...rest }) => ({ key, ...rest })) as never)
    }
    restored.push({ name: entry.name, count })
  }
  return { database: target.databaseName, collections: restored }
}
