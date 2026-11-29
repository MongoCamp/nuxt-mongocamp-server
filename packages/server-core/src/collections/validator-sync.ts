import { createHash } from 'node:crypto'
import type { Db, Document } from 'mongodb'
import { BSON, MongoServerError } from 'mongodb'
import type { MongocampLogger } from '../logger'
import type { DeclaredCollection } from './declarations'
import { validatorOf } from './mongo-jsonschema'

/**
 * The validator of MongoDB for the declared collections (2.3.0), set when the declarations are registered. The validator of a declared
 * collection belongs to its declaration:
 *
 * - mode `off` never touches the collection;
 * - a missing collection is created with the validator, an existing one gets it by `collMod` only when validator, level or action differ
 *   (every instance of an application runs the sync at its start, the second one changes nothing);
 * - the level is `moderate`: documents that were stored before and do not match can still be changed; the action is the mode (`warn`
 *   logs in MongoDB, `error` refuses);
 * - the validator carries a hash of its content in the `description` of its root (`[mongocamp <hash>]`): a validator whose content no
 *   longer matches its hash, or one without hash, was changed outside the declaration (`PATCH …/options`, the shell) and is replaced and
 *   reported as drift; a validator that matches its hash but not the declaration is from an older version of the declaration;
 * - a failure (missing `collMod` right, a view) is logged and does not stop the start.
 */

export type ValidatorSyncAction = 'created' | 'unchanged' | 'replaced' | 'skipped' | 'failed'

export interface ValidatorSyncResult {
  collection: string
  action: ValidatorSyncAction
  /** Conversion warnings, drift and failures, also logged. */
  warnings: string[]
}

export const SyncValidationLevel = 'moderate'

const NamespaceExists = 48

/** A value with the keys of every object sorted, so that two validators compare by content and not by the order of their keys. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical)
  }
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, entry]) => [key, canonical(entry)]))
  }
  return value
}

const MarkerPattern = /\s*\[mongocamp ([0-9a-f]{12})\]$/

/** A short hash of the content of a `$jsonSchema` (keys sorted). */
function contentHash(jsonSchema: Document): string {
  return createHash('sha256').update(BSON.EJSON.stringify(canonical(jsonSchema) as Document, { relaxed: false })).digest('hex').slice(0, 12)
}

/** The `$jsonSchema` with the hash of its content at the end of the `description` of its root. */
export function markValidator(jsonSchema: Document): Document {
  const description = typeof jsonSchema.description === 'string' ? `${jsonSchema.description} ` : ''
  return { ...jsonSchema, description: `${description}[mongocamp ${contentHash(jsonSchema)}]` }
}

/** Whether a `$jsonSchema` is as the sync wrote it: it has the marker and its content matches the hash of the marker. */
export function isUntouched(jsonSchema: unknown): boolean {
  if (jsonSchema === null || typeof jsonSchema !== 'object' || typeof (jsonSchema as Document).description !== 'string') {
    return false
  }
  const { description, ...rest } = jsonSchema as Document
  const match = MarkerPattern.exec(description as string)
  if (match === null) {
    return false
  }
  const original = (description as string).slice(0, match.index)
  return contentHash(original === '' ? rest : { ...rest, description: original }) === match[1]
}

export function sameValidator(a: unknown, b: unknown): boolean {
  return BSON.EJSON.stringify(canonical(a) as Document, { relaxed: false }) === BSON.EJSON.stringify(canonical(b) as Document, { relaxed: false })
}

/** Sets the validator of one declared collection; never throws. */
export async function syncValidator(db: Db, declared: DeclaredCollection, logger: MongocampLogger): Promise<ValidatorSyncResult> {
  const collection = `${db.databaseName}:${declared.definition.name}`
  const result = (action: ValidatorSyncAction, warnings: string[] = []): ValidatorSyncResult => {
    for (const warning of warnings) {
      logger.warn(`[mongocamp] validator of ${collection}: ${warning}`)
    }
    if (action === 'created' || action === 'replaced') {
      logger.info(`[mongocamp] validator of ${collection} ${action} (validationAction ${declared.validation})`)
    }
    return { collection, action, warnings }
  }
  if (declared.validation === 'off') {
    return result('skipped')
  }
  const { jsonSchema, warnings } = validatorOf(declared.definition)
  if (jsonSchema === undefined) {
    return result('skipped', warnings)
  }
  const target = { validator: { $jsonSchema: markValidator(jsonSchema) }, validationLevel: SyncValidationLevel, validationAction: declared.validation }
  try {
    const name = declared.definition.name
    let entry = (await db.listCollections({ name }, { nameOnly: false }).toArray())[0]
    if (entry === undefined) {
      try {
        await db.createCollection(name, target)
        return result('created', warnings)
      }
      catch (error) {
        // another instance created it in the meantime
        if (!(error instanceof MongoServerError && error.code === NamespaceExists)) {
          throw error
        }
        entry = (await db.listCollections({ name }, { nameOnly: false }).toArray())[0]
      }
    }
    if (entry?.type === 'view') {
      return result('failed', [...warnings, 'the collection is a view, a view has no validator'])
    }
    const options: Document = entry?.options ?? {}
    const current = { validator: options.validator, validationLevel: options.validationLevel, validationAction: options.validationAction }
    if (sameValidator(current.validator, target.validator) && current.validationLevel === target.validationLevel && current.validationAction === target.validationAction) {
      return result('unchanged', warnings)
    }
    const changed = current.validator !== undefined && !sameValidator(current.validator, target.validator)
    const drift = changed && !isUntouched((current.validator as Document).$jsonSchema)
    await db.command({ collMod: name, ...target })
    if (changed && !drift) {
      logger.info(`[mongocamp] validator of ${collection}: the declaration changed`)
    }
    return result('replaced', drift ? [...warnings, 'the validator was changed outside the declaration and is replaced'] : warnings)
  }
  catch (error) {
    return result('failed', [...warnings, `could not be set, the server starts without it: ${error instanceof Error ? error.message : String(error)}`])
  }
}
