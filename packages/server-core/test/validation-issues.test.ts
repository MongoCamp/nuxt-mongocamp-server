import { MongoServerError } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { describeDatabaseError, statusOfDatabaseError, validationIssuesOf } from '../src/http/database-errors'
import { ErrorCodes } from '../src/http/error-codes'
import { MongocampError, toErrorResponse } from '../src/http/errors'

// 2.3.0 (plan 03 phase 5): documents that are not valid are answered with 400 and the fields in `issues`; the details of a 121 error of
// the validator of MongoDB are read without the values that were considered. The samples are the errInfo of MongoDB 8.

const sampleSingle = { failingDocumentId: 'x', details: { operatorName: '$jsonSchema', schemaRulesNotSatisfied: [{ operatorName: 'properties', propertiesNotSatisfied: [{ propertyName: 'name', description: 'name must be a text', details: [{ operatorName: 'bsonType', specifiedAs: { bsonType: 'string' }, reason: 'type did not match', consideredValue: 5, consideredType: 'int' }] }, { propertyName: 'qty', details: [{ operatorName: 'minimum', specifiedAs: { minimum: 1 }, reason: 'comparison failed', consideredValue: 0 }] }, { propertyName: 'status', details: [{ operatorName: 'enum', specifiedAs: { enum: ['open', 'done'] }, reason: 'value was not found in enum', consideredValue: 'secret-status' }] }, { propertyName: 'items', details: [{ operatorName: 'items', reason: 'At least one item did not match the sub-schema', itemIndex: 1, details: [{ operatorName: 'properties', propertiesNotSatisfied: [{ propertyName: 'n', details: [{ operatorName: 'bsonType', specifiedAs: { bsonType: 'int' }, reason: 'type did not match', consideredValue: 'x', consideredType: 'string' }] }] }, { operatorName: 'required', specifiedAs: { required: ['sku'] }, missingProperties: ['sku'] }] }] }, { propertyName: 'address', details: [{ operatorName: 'properties', propertiesNotSatisfied: [{ propertyName: 'zip', details: [{ operatorName: 'pattern', specifiedAs: { pattern: '^[0-9]{5}$' }, reason: 'regular expression did not match', consideredValue: 'secret-zip' }] }] }] }] }, { operatorName: 'additionalProperties', specifiedAs: { additionalProperties: false }, additionalProperties: ['extra'] }] } }
const sampleMissing = { failingDocumentId: 'x', details: { operatorName: '$jsonSchema', schemaRulesNotSatisfied: [{ operatorName: 'required', specifiedAs: { required: ['name', 'items'] }, missingProperties: ['items', 'name'] }] } }
const sampleQuery = { failingDocumentId: 'x', details: { operatorName: '$gt', specifiedAs: { qty: { $gt: 0 } }, reason: 'comparison failed', consideredValue: -1 } }

function validationError(errInfo: Record<string, unknown> | undefined): MongoServerError {
  return new MongoServerError({ ok: 0, code: 121, codeName: 'DocumentValidationFailure', errmsg: 'Document failed validation', ...(errInfo !== undefined ? { errInfo } : {}) })
}

describe('issues of a document that the validator of MongoDB refuses', () => {
  it('names nested fields, array items, missing and additional fields with the rules, without the considered values', () => {
    const issues = validationIssuesOf(validationError(sampleSingle))
    expect(issues).toEqual([
      { path: 'name', message: 'name must be a text' },
      { path: 'qty', message: 'minimum: comparison failed (expected minimum 1)' },
      { path: 'status', message: 'enum: value was not found in enum (expected enum open|done)' },
      { path: 'items.1.n', message: 'bsonType: type did not match (expected bsonType int)' },
      { path: 'items.1.sku', message: 'is required' },
      { path: 'address.zip', message: 'pattern: regular expression did not match (expected pattern ^[0-9]{5}$)' },
      { path: 'extra', message: 'is not allowed' },
    ])
    expect(JSON.stringify(issues)).not.toMatch(/secret-/)
  })

  it('names every missing field', () => {
    expect(validationIssuesOf(validationError(sampleMissing))).toEqual([
      { path: 'items', message: 'is required' },
      { path: 'name', message: 'is required' },
    ])
  })

  it('names the field of a query validator', () => {
    expect(validationIssuesOf(validationError(sampleQuery))).toEqual([{ path: 'qty', message: '$gt: comparison failed' }])
  })

  it('gives one issue for the whole document without details, none for other errors', () => {
    expect(validationIssuesOf(validationError(undefined))).toEqual([{ path: '', message: 'the document does not match the validator of the collection' }])
    expect(validationIssuesOf(new MongoServerError({ ok: 0, code: 11000, errmsg: 'E11000 duplicate key error' }))).toBeUndefined()
  })

  it('is a bad request with code 121 and the issues in the body', async () => {
    const error = validationError(sampleMissing)
    expect(statusOfDatabaseError(error)).toBe(400)
    expect(describeDatabaseError(error)).toMatchObject({ code: 121, issues: [{ path: 'items' }, { path: 'name' }] })
    const response = toErrorResponse(error, () => {})
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 121, msg: 'Document failed validation', issues: [{ path: 'items', message: 'is required' }, { path: 'name', message: 'is required' }] })
  })

  it('answers a changed _id (ImmutableField, 66) with 400', () => {
    expect(statusOfDatabaseError(new MongoServerError({ ok: 0, code: 66, codeName: 'ImmutableField', errmsg: 'the (immutable) field \'_id\' was found to have been altered' }))).toBe(400)
  })
})

describe('MongocampError.validation', () => {
  it('is a bad request with the validation code and the issues; other errors have no issues', async () => {
    const response = toErrorResponse(MongocampError.validation([{ path: 'qty', message: 'must be positive' }]))
    expect(response.status).toBe(400)
    expect(response.headers.get('x-error-code')).toBe(String(ErrorCodes.validationFailed))
    expect(await response.json()).toEqual({ code: ErrorCodes.validationFailed, msg: 'the document is not valid', additionalInfo: '', issues: [{ path: 'qty', message: 'must be positive' }] })
    expect(await toErrorResponse(MongocampError.badRequest('x')).json()).not.toHaveProperty('issues')
  })
})
