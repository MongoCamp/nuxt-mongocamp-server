import type { Document } from 'mongodb'
import { isPlainObject } from '../bson/request'
import type { ValidationIssue } from '../http/errors'
import { MongocampError } from '../http/errors'

/**
 * 3.2.0: the field names a client may not store (`DOCUMENTS_CHECK_FIELD_NAMES`, default on; `checkFieldNames` of a declaration wins).
 * MongoDB 5+ stores them, but they are a trap for every later reader: a name that starts with `$` (at any depth) turns into an operator
 * once the document is passed into an update or a filter, and a dotted name at the top level cannot be addressed by an update (it is read
 * as a path). A `$` or a `.` in a *value* is fine. Only the input of clients is checked: hooks and writes with the driver are not.
 */

/** The issues of a document (`prefix` for the documents of a request with several: `[3]`). */
export function fieldNameIssues(document: Document, prefix = ''): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  for (const key of Object.keys(document)) {
    if (key.includes('.') && !key.startsWith('$')) {
      issues.push({ path: join(prefix, key), message: 'a field name at the top level must not contain "."' })
    }
  }
  collectDollarKeys(document, prefix, issues)
  return issues
}

function join(prefix: string, key: string): string {
  return prefix === '' ? key : `${prefix}.${key}`
}

function collectDollarKeys(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => collectDollarKeys(entry, join(path, String(index)), issues))
    return
  }
  if (!isPlainObject(value)) {
    return
  }
  for (const [key, entry] of Object.entries(value)) {
    const entryPath = join(path, key)
    if (key.startsWith('$')) {
      issues.push({ path: entryPath, message: 'a field name must not start with "$"' })
      continue
    }
    collectDollarKeys(entry, entryPath, issues)
  }
}

/** The modifiers of `$push` / `$addToSet` around the values (`{ $each: [...], $slice: 3 }`). */
const ArrayModifiers = new Set(['$each', '$position', '$slice', '$sort'])

/**
 * The issues of the values an update stores: `$set`, `$setOnInsert`, `$push` and `$addToSet` (other operators take numbers, names or
 * conditions). The paths of the update itself may use dots and the positional operators (`items.$.qty`).
 */
export function updateFieldNameIssues(update: Document): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  for (const [operator, fields] of Object.entries(update)) {
    if (!isPlainObject(fields)) {
      continue
    }
    for (const [path, value] of Object.entries(fields)) {
      const at = `${operator}.${path}`
      if (operator === '$set' || operator === '$setOnInsert') {
        collectDollarKeys(value, at, issues)
      }
      else if (operator === '$push' || operator === '$addToSet') {
        if (isPlainObject(value) && Object.keys(value).length > 0 && Object.keys(value).every(key => ArrayModifiers.has(key))) {
          collectDollarKeys(value.$each, `${at}.$each`, issues)
        }
        else {
          collectDollarKeys(value, at, issues)
        }
      }
    }
  }
  return issues
}

/** 400 (code 4010) with the paths in `issues` when there are any. */
export function refuseFieldNames(issues: ValidationIssue[]): void {
  if (issues.length > 0) {
    throw MongocampError.validation(issues, 'field names must not start with "$" or contain "." at the top level (DOCUMENTS_CHECK_FIELD_NAMES)')
  }
}
