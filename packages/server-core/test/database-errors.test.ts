import { MongoNetworkTimeoutError, MongoServerError, MongoServerSelectionError } from 'mongodb'
import { describe, expect, it } from 'vitest'
import {
  ConnectionErrorMessage,
  describeDatabaseError,
  findDatabaseError,
  removeErrorDetails,
  removeInternalDetails,
  removeInternalNames,
  statusOfDatabaseError,
} from '../src/http/database-errors'
import { InternalErrorMessage, MongocampError, toErrorResponse } from '../src/http/errors'

// ported from mongocamp-server `exception/DatabaseErrorDescriptionSuite.scala` (with the error classes of the Node driver)

const internalHost = 'db-host.internal'

function serverError(code: number, codeName: string, errmsg = 'failed'): MongoServerError {
  return new MongoServerError({ ok: 0, errmsg, code, codeName })
}

describe('database errors', () => {
  it('describes a failed command by the message and the code of the database', () => {
    const description = describeDatabaseError(serverError(15959, 'Location15959', 'the match filter must be an expression in an object'))
    expect(description.code).toBe(15959)
    expect(description.msg).toBe('the match filter must be an expression in an object')
  })

  it('finds a database error wrapped in another error', () => {
    const wrapped = new Error('wrapper', { cause: new Error('inner', { cause: serverError(2, 'BadValue') }) })
    expect(findDatabaseError(wrapped)).toBeInstanceOf(MongoServerError)
    expect(findDatabaseError(new Error('no database error'))).toBeUndefined()
  })

  it('does not reveal the cluster for connection errors', () => {
    const selection = new MongoServerSelectionError(`Server selection timed out after 30000 ms, servers=[{address=${internalHost}:27017}]`, {} as never)
    expect(describeDatabaseError(selection).msg).toBe(ConnectionErrorMessage)
    expect(describeDatabaseError(new MongoNetworkTimeoutError(`connection to ${internalHost}:27017 timed out`)).msg).toBe(ConnectionErrorMessage)
  })

  it('removes the address of the server and the complete response from other messages', () => {
    expect(removeInternalDetails(`Bulk write operation error on server ${internalHost}:27017. Write errors: [duplicate key].`))
      .toBe('Bulk write operation error. Write errors: [duplicate key].')
    expect(removeInternalDetails(`Query failed with error code 2 on server ${internalHost}:27017. The full response is {"ok": 0.0}`))
      .toBe('Query failed with error code 2')
    expect(removeInternalDetails(`Write failed: E11000 duplicate key on MongoDB server ${internalHost}:27017`))
      .toBe('Write failed: E11000 duplicate key')
    expect(removeInternalDetails('Index 0 out of bounds')).toBe('Index 0 out of bounds')
  })

  it('maps the code of the database to the status', () => {
    expect(statusOfDatabaseError(serverError(11000, 'DuplicateKey'))).toBe(409)
    expect(statusOfDatabaseError(serverError(85, 'IndexOptionsConflict'))).toBe(409)
    expect(statusOfDatabaseError(serverError(27, 'IndexNotFound'))).toBe(404)
    expect(statusOfDatabaseError(serverError(26, 'NamespaceNotFound'))).toBe(404)
    expect(statusOfDatabaseError(serverError(72, 'InvalidOptions'))).toBe(400)
    expect(statusOfDatabaseError(serverError(40324, 'Location40324'))).toBe(400)
    // not known to be the fault of the client
    expect(statusOfDatabaseError(serverError(91, 'ShutdownInProgress'))).toBe(500)
    expect(statusOfDatabaseError(serverError(13, 'Unauthorized'))).toBe(500)
    expect(statusOfDatabaseError(new MongoNetworkTimeoutError('timeout'))).toBe(500)
  })

  it('removes the names of the database and the collection, the ids of an index build and the duplicate values', () => {
    const indexBuild = 'Write failed with error code 11000 and error message \'Index build failed: c70f2a29-4a10-449d-bcaa-e86ed870d80a: Collection test.errorProbe ( 1a9f2066-0770-4eb9-9da4-1b333a16056b ) :: caused by :: E11000 duplicate key error collection: test.errorProbe index: dupIdx dup key: { a: 1 }\''
    expect(removeInternalDetails(indexBuild)).toBe('Write failed with error code 11000 and error message \'Index build failed: E11000 duplicate key error, index: dupIdx\'')
    expect(removeInternalNames('E11000 duplicate key error collection: shop.customers index: _id_ dup key: { _id: "secret-id" }')).toBe('E11000 duplicate key error, index: _id_')
    expect(removeInternalNames('E11000 duplicate key error collection: shop.customers index: email_1 dup key: { email: { a: 1 } }')).toBe('E11000 duplicate key error, index: email_1')
    expect(removeInternalNames('Unrecognized pipeline stage name: \'$bogus\'')).toBe('Unrecognized pipeline stage name: \'$bogus\'')
  })

  it('cleans the message of a command error too', () => {
    const error = serverError(11000, 'DuplicateKey', 'E11000 duplicate key error collection: shop.customers index: email_1 dup key: { email: "a@b.c" }')
    expect(describeDatabaseError(error).msg).toBe('E11000 duplicate key error, index: email_1')
  })

  it('removes the details of a write error, they hold the values that were considered', () => {
    const message = 'Write error: WriteError{code=121, message=\'Document failed validation\', details={ "failingDocumentId": 1, "details": { "operatorName": "$jsonSchema", "propertiesNotSatisfied": [ { "propertyName": "age", "details": [ { "consideredValue": "secret-value-xyz" } ] } ] } }}'
    const cleaned = removeErrorDetails(message)
    expect(cleaned).not.toContain('secret-value-xyz')
    expect(cleaned).toBe('Write error: WriteError{code=121, message=\'Document failed validation\'}')
  })

  it('leaves a message without details as it is', () => {
    const message = 'Write error: WriteError{code=11000, message=\'E11000 duplicate key error\'}'
    expect(removeErrorDetails(message)).toBe(message)
  })

  it('removes the details of several errors', () => {
    const message = '[BulkWriteError{index=0, code=121, message=\'x\', details={"a": {"b": 1}}}, BulkWriteError{index=1, code=121, message=\'y\', details={"c": 2}}]'
    expect(removeErrorDetails(message)).toBe('[BulkWriteError{index=0, code=121, message=\'x\'}, BulkWriteError{index=1, code=121, message=\'y\'}]')
  })
})

describe('error responses', () => {
  it('answers a MongocampError with its status, the ErrorDescription and the error headers', async () => {
    const response = toErrorResponse(MongocampError.badRequest('empty filter', 4003))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ code: 4003, msg: 'empty filter', additionalInfo: '' })
    expect(response.headers.get('x-error-code')).toBe('4003')
    expect(response.headers.get('x-error-message')).toBe('empty filter')
    expect(response.headers.get('x-error-additional-info')).toBe('')
  })

  it('answers a database error with the status of its code and without internal names', async () => {
    const response = toErrorResponse(serverError(11000, 'DuplicateKey', 'E11000 duplicate key error collection: shop.customers index: _id_ dup key: { _id: "x" }'), () => {})
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ code: 11000, msg: 'E11000 duplicate key error, index: _id_', additionalInfo: '' })
  })

  it('answers other errors with 500, code -1 and a generic message; the message of the error only with exposeInternal (2.5.0)', async () => {
    const logged: unknown[] = []
    const response = toErrorResponse(new Error('boom at /srv/app/secret.ts'), error => logged.push(error))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ code: -1, msg: InternalErrorMessage, additionalInfo: '' })
    expect(response.headers.get('x-error-message')).toBe(InternalErrorMessage)
    expect(logged).toEqual([new Error('boom at /srv/app/secret.ts')])
    const exposed = toErrorResponse(new Error('boom'), () => {}, { exposeInternal: true })
    expect(await exposed.json()).toEqual({ code: -1, msg: 'boom', additionalInfo: '' })
  })

  it('keeps the error headers on one line', () => {
    const response = toErrorResponse(MongocampError.badRequest('line one\nline two – ✓'))
    expect(response.headers.get('x-error-message')).toBe('line one line two ? ?')
  })

  it('has helpers with the status codes of MongoCampException', () => {
    expect(MongocampError.forbidden('stage not allowed', 4031).status).toBe(403)
    expect(MongocampError.unauthorized().code).toBe(4011)
    expect(MongocampError.decodeFailure('body').code).toBe(4001)
    expect(MongocampError.decodeFailure('query parameter page').message).toBe('Invalid value for: query parameter page')
  })
})
