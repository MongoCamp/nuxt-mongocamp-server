import type { H3 } from 'h3'
import type { Document } from 'mongodb'
import type { Schemas } from '../api-types'
import type { AuthorizedUser } from '../auth/model'
import { decodeAnyObject, jsonResponse } from '../bson/json'
import { convertFields, convertToOperationMap, isPlainObject } from '../bson/request'
import type { MongocampContext } from '../context'
import type { DocumentService } from '../documents/service'
import { inTransaction } from '../documents/transaction'
import { describeDatabaseError, findDatabaseError } from '../http/database-errors'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { readJson } from '../http/input'
import { asObject } from '../http/validate'

/**
 * Several writes in one request (2.10.0, `POST /mongodb/batch`): inserts, replaces, partial updates and deletes of any collections, each
 * through the document service like its own route (grants, access rules, hooks, validation, behaviours, events). `atomic` (default) runs
 * them in one transaction — all or nothing, events after the commit, 501 without a replica set; `atomic: false` runs them one after
 * another and reports each result.
 */

/** The most operations of one batch. */
export const MaxBatchOperations = 1000

type BatchOperation = Schemas['BatchOperation']
type BatchResult = Schemas['BatchResult']

const operations = ['insert', 'replace', 'update', 'delete'] as const

/** Checks and decodes the operations of a body (400 naming the position of a wrong one). */
export function readBatch(body: unknown): { atomic: boolean, operations: Array<BatchOperation & { decoded?: Document }> } {
  const object = asObject(body)
  const atomic = object.atomic === undefined ? true : object.atomic
  if (typeof atomic !== 'boolean') {
    throw MongocampError.decodeFailure('body', 'field atomic')
  }
  if (!Array.isArray(object.operations)) {
    throw MongocampError.decodeFailure('body', 'field operations')
  }
  if (object.operations.length === 0) {
    throw MongocampError.badRequest('the batch has no operations', ErrorCodes.emptyBatch)
  }
  if (object.operations.length > MaxBatchOperations) {
    throw new MongocampError(`a batch has at most ${MaxBatchOperations} operations, got ${object.operations.length}`, 413, ErrorCodes.batchTooLarge)
  }
  return {
    atomic,
    operations: object.operations.map((entry: unknown, index: number) => {
      const invalid = (what: string) => MongocampError.decodeFailure('body', `operations[${index}].${what}`)
      if (!isPlainObject(entry)) {
        throw MongocampError.decodeFailure('body', `operations[${index}]`)
      }
      const { op, collection, id, document } = entry as Record<string, unknown>
      if (typeof op !== 'string' || !(operations as readonly string[]).includes(op)) {
        throw invalid('op (insert, replace, update or delete)')
      }
      if (typeof collection !== 'string' || collection.trim() === '') {
        throw invalid('collection')
      }
      if (op !== 'insert' && (typeof id !== 'string' || id === '')) {
        throw invalid('id')
      }
      if (op !== 'delete' && !isPlainObject(document)) {
        throw invalid('document')
      }
      return {
        op: op as BatchOperation['op'],
        collection,
        ...(typeof id === 'string' ? { id } : {}),
        ...(op !== 'delete' ? { decoded: convertFields(decodeAnyObject(document)) } : {}),
      }
    }),
  }
}

/** Runs one operation with a document service (bound to a transaction or not). */
export async function runOperation(service: DocumentService, user: AuthorizedUser, operation: BatchOperation & { decoded?: Document }): Promise<BatchResult> {
  switch (operation.op) {
    case 'insert': {
      const result = await service.insert(user, operation.collection, operation.decoded!)
      return { ok: true, ...(result.insertedIds?.[0] !== undefined ? { insertedId: result.insertedIds[0] } : {}) }
    }
    case 'replace': {
      const result = await service.replace(user, operation.collection, operation.id!, operation.decoded!)
      return { ok: true, matchedCount: result.matchedCount, modifiedCount: result.modifiedCount }
    }
    case 'update': {
      const result = await service.update(user, operation.collection, operation.id!, convertToOperationMap(operation.decoded!))
      return { ok: true, matchedCount: result.matchedCount, modifiedCount: result.modifiedCount }
    }
    case 'delete': {
      const result = await service.remove(user, operation.collection, operation.id!)
      return { ok: true, deletedCount: result.deletedCount }
    }
  }
}

/** The error of a failed operation of a non-atomic batch, as the routes would describe it. */
function describeFailure(error: unknown): Schemas['ErrorDescription'] {
  if (error instanceof MongocampError) {
    return error.description
  }
  const database = findDatabaseError(error)
  if (database !== undefined) {
    return describeDatabaseError(database)
  }
  throw error
}

export function registerBatchRoutes(app: H3, context: MongocampContext): void {
  app.post('/mongodb/batch', async (event) => {
    const user = await context.auth.authenticate(event.req)
    const batch = readBatch(await readJson(event))
    if (batch.atomic) {
      const results = await inTransaction(context, async (service) => {
        const done: BatchResult[] = []
        for (const [index, operation] of batch.operations.entries()) {
          try {
            done.push(await runOperation(service, user, operation))
          }
          catch (error) {
            // the transaction is aborted; the answer names the operation
            if (error instanceof MongocampError) {
              throw new MongocampError(`operation ${index} (${operation.op} ${operation.collection}): ${error.message}`, error.status, error.code, error.additionalInfo, error.issues, error.current)
            }
            throw error
          }
        }
        return done
      })
      return jsonResponse({ atomic: true, results } satisfies Schemas['BatchResponse'])
    }
    const results: BatchResult[] = []
    for (const operation of batch.operations) {
      try {
        results.push(await runOperation(context.documents, user, operation))
      }
      catch (error) {
        results.push({ ok: false, error: describeFailure(error) })
      }
    }
    return jsonResponse({ atomic: false, results } satisfies Schemas['BatchResponse'])
  })
}
