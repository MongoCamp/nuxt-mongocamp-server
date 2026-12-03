import type { Document } from 'mongodb'
import { BSON } from 'mongodb'
import { isPlainObject } from '../bson/request'
import type { UserInformation } from '../auth/model'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { combineScopes } from '../documents/scope'
import { checkFieldPath } from './behaviours'
import { collectionOf } from './names'
import { getPath, setPath } from './protect'
import type { MongocampCollectionDefinition } from './declarations'

/**
 * Access rules of declared collections (2.10.0): who reads, creates, updates and deletes which documents, declared next to the schema.
 * An additional layer: the grants of the roles apply first and `owner` keeps working as before — a rule only narrows what they allow.
 *
 *   defineMongocampCollection({
 *     name: 'articles',
 *     schema,
 *     access: {
 *       read: ({ user }) => ({ $or: [{ published: true }, { author: user.userId }] }), // a filter: combined with every read
 *       create: ['editor'],                                                           // roles
 *       update: ({ user }) => ({ author: user.userId }),                              // a filter on the target of the write
 *       delete: false,                                                                // nobody (administrators bypass)
 *     },
 *   })
 *
 * A rule is `true` (everybody with the grant), `false` (nobody), a list of roles (one of them), or a function of the request answering a
 * boolean or a filter. A missing rule restricts nothing. `create` sees the document and answers a boolean. Refused requests answer 403;
 * a document outside a filter is answered like a missing one (404), so nobody learns which ids exist. Administrators bypass the rules
 * (`adminBypass`, default true). Writes with the driver (`useMongocampCore()`) are not checked.
 */

export type AccessOperation = 'read' | 'create' | 'update' | 'delete'

export interface AccessContext {
  user: UserInformation
  isAdmin: boolean
  collectionName: string
  operation: AccessOperation
  /** The document of a `create` (one call per document), or the replacing document of an `update` by replace. */
  document?: Record<string, unknown>
}

/** `true` / a filter: allowed (a filter narrows the documents); `false`: refused. */
export type AccessFunction = (context: AccessContext) => boolean | Document | Promise<boolean | Document>

export type AccessRule = boolean | readonly string[] | AccessFunction

export interface AccessRules {
  read?: AccessRule
  create?: AccessRule
  update?: AccessRule
  delete?: AccessRule
  /** Administrators are not checked (default true). */
  adminBypass?: boolean
}

export interface ResolvedAccess {
  rules: Partial<Record<AccessOperation, AccessRule>>
  adminBypass: boolean
}

/**
 * Rules of one field (2.10.0, `fields` of a declaration): `read` hides the field from every answer for callers without the right (and
 * refuses filters, sorts and projections on it), `write` refuses writes that set it. Functions answer a boolean here.
 */
export interface FieldRule {
  read?: AccessRule
  write?: AccessRule
}

export interface ResolvedFieldRule {
  path: string
  read?: AccessRule
  write?: AccessRule
}

/** Resolves and checks the `fields` of a declaration; empty without. */
export function resolveFieldRules(fields: unknown): ResolvedFieldRule[] {
  if (fields === undefined) {
    return []
  }
  if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
    throw new Error('fields must be an object of field paths and their rules ({ salary: { read: [\'hr\'] } })')
  }
  return Object.entries(fields).map(([path, rule]) => {
    checkFieldPath(path, 'a field of fields')
    if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
      throw new Error(`fields.${path} must be an object with read and/or write`)
    }
    const unknown = Object.keys(rule).filter(key => key !== 'read' && key !== 'write')
    if (unknown.length > 0) {
      throw new Error(`fields.${path} has unknown keys ${unknown.join(', ')} (known: read, write)`)
    }
    const { read, write } = rule as FieldRule
    return {
      path,
      ...(read !== undefined ? { read: checkRule(read, `fields.${path}.read`) } : {}),
      ...(write !== undefined ? { write: checkRule(write, `fields.${path}.write`) } : {}),
    }
  })
}

/**
 * The paths of the field rules a caller fails (`read` or `write`), empty when the declaration has none or an administrator bypasses them
 * (`access.adminBypass`, default true). A rule function answering a filter is an error here.
 */
export async function deniedFieldPaths(
  declared: { fieldRules?: ResolvedFieldRule[], access?: ResolvedAccess } | undefined,
  identity: { user: UserInformation, isAdmin: boolean },
  collectionName: string,
  kind: 'read' | 'write',
): Promise<string[]> {
  const rules = declared?.fieldRules ?? []
  if (rules.length === 0 || ((declared?.access?.adminBypass ?? true) && identity.isAdmin)) {
    return []
  }
  const denied: string[] = []
  for (const rule of rules) {
    if (rule[kind] === undefined) {
      continue
    }
    const operation: AccessOperation = kind === 'read' ? 'read' : 'update'
    const decision = await evaluateRule(rule[kind], { user: identity.user, isAdmin: identity.isAdmin, collectionName, operation })
    if ('scope' in decision && decision.scope !== undefined) {
      throw new Error(`the field rule ${rule.path}.${kind} of the collection ${collectionName} must answer a boolean, not a filter`)
    }
    if (!decision.allowed) {
      denied.push(rule.path)
    }
  }
  return denied
}

/** How a rule is shown to clients (declaration answer): the functions stay on the server. */
export interface AccessRuleSummary {
  kind: 'all' | 'none' | 'roles' | 'custom'
  roles?: string[]
}

export const AccessOperations: readonly AccessOperation[] = ['read', 'create', 'update', 'delete']

function checkRule(rule: unknown, what: string): AccessRule {
  if (typeof rule === 'boolean' || typeof rule === 'function') {
    return rule as AccessRule
  }
  if (Array.isArray(rule) && rule.every(role => typeof role === 'string' && role.trim() !== '')) {
    return [...rule]
  }
  throw new Error(`${what} must be true, false, a list of role names or a function`)
}

/** Resolves and checks the `access` of a declaration; undefined without rules. */
export function resolveAccess(access: unknown): ResolvedAccess | undefined {
  if (access === undefined) {
    return undefined
  }
  if (typeof access !== 'object' || access === null || Array.isArray(access)) {
    throw new Error('access must be an object with read, create, update, delete and adminBypass')
  }
  const known = [...AccessOperations, 'adminBypass']
  const unknown = Object.keys(access).filter(key => !known.includes(key))
  if (unknown.length > 0) {
    throw new Error(`access has unknown keys ${unknown.join(', ')} (known: ${known.join(', ')})`)
  }
  const rules: ResolvedAccess['rules'] = {}
  for (const operation of AccessOperations) {
    const rule = (access as Record<string, unknown>)[operation]
    if (rule !== undefined) {
      rules[operation] = checkRule(rule, `access.${operation}`)
    }
  }
  const adminBypass = (access as AccessRules).adminBypass
  if (adminBypass !== undefined && typeof adminBypass !== 'boolean') {
    throw new Error('access.adminBypass must be true or false')
  }
  return { rules, adminBypass: adminBypass ?? true }
}

export function summarizeRule(rule: AccessRule | undefined): AccessRuleSummary {
  if (rule === undefined || rule === true) {
    return { kind: 'all' }
  }
  if (rule === false) {
    return { kind: 'none' }
  }
  if (typeof rule === 'function') {
    return { kind: 'custom' }
  }
  return { kind: 'roles', roles: [...rule] }
}

/** The rules of a declaration as clients see them (`GET …/declaration`). */
export function describeAccess(access: ResolvedAccess): Record<AccessOperation, AccessRuleSummary> & { adminBypass: boolean } {
  return {
    read: summarizeRule(access.rules.read),
    create: summarizeRule(access.rules.create),
    update: summarizeRule(access.rules.update),
    delete: summarizeRule(access.rules.delete),
    adminBypass: access.adminBypass,
  }
}

/** The answer of a rule: allowed without condition, refused, or allowed for the documents of a filter. */
export type AccessDecision = { allowed: true, scope?: Document } | { allowed: false }

/** Evaluates a rule for a request (`create` must answer a boolean). */
export async function evaluateRule(rule: AccessRule | undefined, context: AccessContext): Promise<AccessDecision> {
  if (rule === undefined || rule === true) {
    return { allowed: true }
  }
  if (rule === false) {
    return { allowed: false }
  }
  if (typeof rule !== 'function') {
    const roles = rule as readonly string[]
    return context.user.roles.some(role => roles.includes(role)) ? { allowed: true } : { allowed: false }
  }
  const answer = await rule(context)
  if (answer === true) {
    return { allowed: true }
  }
  if (answer === false) {
    return { allowed: false }
  }
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) {
    throw new Error(`the access rule ${context.operation} of the collection ${context.collectionName} answered neither a boolean nor a filter`)
  }
  if (context.operation === 'create') {
    throw new Error(`the access rule create of the collection ${context.collectionName} must answer a boolean, not a filter`)
  }
  return { allowed: true, scope: answer }
}

/** A scope that matches no document. */
const NoDocuments: Document = { _id: { $in: [] } }

function refused(operation: AccessOperation, collection: string): MongocampError {
  return MongocampError.forbidden(`the access rules of the collection ${collection} do not allow ${operation === 'read' ? 'reading' : `to ${operation}`} for this user`, ErrorCodes.accessDenied)
}

function sameValue(a: unknown, b: unknown): boolean {
  return BSON.EJSON.stringify({ v: a }, { relaxed: false }) === BSON.EJSON.stringify({ v: b }, { relaxed: false })
}

function overlapping(path: string, rule: string): boolean {
  return path === rule || path.startsWith(`${rule}.`) || rule.startsWith(`${path}.`)
}

function refusedFields(fields: string[], collection: string): MongocampError {
  return new MongocampError(`the field rules of the collection ${collection} do not allow this user to write ${fields.join(', ')}`, 403, ErrorCodes.accessDenied, '', fields.map(path => ({ path, message: 'not writable for this user' })))
}

/** Registers the rules of the given declarations. The returned function removes them. */
export function registerAccess(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  const declaredFor = (collection: string) => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) ? declared : undefined
  }
  const accessFor = (collection: string): ResolvedAccess | undefined => declaredFor(collection)?.access
  const deniedFields = (event: { user: UserInformation, isAdmin?: boolean, collectionName: string }, kind: 'read' | 'write') =>
    deniedFieldPaths(declaredFor(event.collectionName), { user: event.user, isAdmin: event.isAdmin === true }, event.collectionName, kind)
  const decide = async (
    event: { user: UserInformation, isAdmin?: boolean, collectionName: string },
    operation: AccessOperation,
    document?: Record<string, unknown>,
  ): Promise<AccessDecision | undefined> => {
    const access = accessFor(event.collectionName)
    if (access === undefined || access.rules[operation] === undefined || (access.adminBypass && event.isAdmin === true)) {
      return undefined
    }
    return evaluateRule(access.rules[operation], {
      user: event.user,
      isAdmin: event.isAdmin === true,
      collectionName: event.collectionName,
      operation,
      ...(document !== undefined ? { document } : {}),
    })
  }
  // the target of a single or many write: refused (403) or narrowed by the filter of the rule (a document outside answers 404)
  const narrow = async (event: { user: UserInformation, isAdmin?: boolean, collectionName: string, filter: Document }, operation: 'update' | 'delete', document?: Record<string, unknown>) => {
    const decision = await decide(event, operation, document)
    if (decision === undefined) {
      return
    }
    if (!decision.allowed) {
      throw refused(operation, event.collectionName)
    }
    if (decision.scope !== undefined) {
      event.filter = combineScopes(event.filter, [decision.scope])
    }
  }
  const removers = [
    // field write rules (2.10.0): a document that sets a field the caller may not write is refused, also inside an insertMany or import
    context.interceptors.on('document:beforeInsert', async (event: WriteInterceptorPayloads['document:beforeInsert']) => {
      const denied = await deniedFields(event, 'write')
      const set = denied.filter(path => event.documents.some(document => getPath(document, path) !== undefined))
      if (set.length > 0) {
        throw refusedFields(set, event.collectionName)
      }
    }, { stage: 'guard' }),
    // a replace keeps the stored values of fields the caller may not read or write when it leaves them out (a document that was read
    // without them can be sent back); a changed value of a field it may not write is refused
    context.interceptors.on('document:beforeReplace', async (event: WriteInterceptorPayloads['document:beforeReplace']) => {
      const notWritable = await deniedFields(event, 'write')
      const notReadable = await deniedFields(event, 'read')
      const kept = [...new Set([...notWritable, ...notReadable])]
      if (kept.length === 0) {
        return
      }
      const stored = await collectionOf(context.database, event.collectionName).findOne(event.filter, { projection: Object.fromEntries(kept.map(path => [path, 1])), ...(event.session !== undefined ? { session: event.session } : {}) })
      const changed = notWritable.filter(path => getPath(event.document, path) !== undefined && !sameValue(getPath(event.document, path), stored === null ? undefined : getPath(stored, path)))
      if (changed.length > 0) {
        throw refusedFields(changed, event.collectionName)
      }
      for (const path of kept) {
        const value = stored === null ? undefined : getPath(stored, path)
        if (getPath(event.document, path) === undefined && value !== undefined) {
          setPath(event.document, path, value)
        }
      }
    }, { stage: 'guard' }),
    context.interceptors.on('document:beforeUpdate', async (event: WriteInterceptorPayloads['document:beforeUpdate']) => {
      const denied = await deniedFields(event, 'write')
      if (denied.length === 0) {
        return
      }
      const touched = new Set<string>()
      for (const [operator, fields] of Object.entries(event.update)) {
        if (!operator.startsWith('$') || !isPlainObject(fields)) {
          continue
        }
        for (const [path, value] of Object.entries(fields)) {
          // $rename also writes the new name
          for (const target of operator === '$rename' && typeof value === 'string' ? [path, value] : [path]) {
            denied.filter(rule => overlapping(target, rule)).forEach(rule => touched.add(rule))
          }
        }
      }
      if (touched.size > 0) {
        throw refusedFields([...touched], event.collectionName)
      }
    }, { stage: 'guard' }),
    // after the guard of protect (registered before): the rule sees the document without the fields a client cannot write
    context.interceptors.on('document:beforeInsert', async (event: WriteInterceptorPayloads['document:beforeInsert']) => {
      for (const [index, document] of event.documents.entries()) {
        const decision = await decide(event, 'create', document)
        if (decision !== undefined && !decision.allowed) {
          const error = refused('create', event.collectionName)
          if (event.documents.length > 1) {
            error.message = `${error.message} (document ${event.lines?.[index] ?? index})`
          }
          throw error
        }
      }
    }, { stage: 'guard' }),
    context.interceptors.on('document:beforeReplace', event => narrow(event, 'update', event.document), { stage: 'guard' }),
    context.interceptors.on('document:beforeUpdate', event => narrow(event, 'update'), { stage: 'guard' }),
    context.interceptors.on('document:beforeDelete', event => narrow(event, 'delete'), { stage: 'guard' }),
    context.interceptors.on('document:beforeRead', async (event: WriteInterceptorPayloads['document:beforeRead']) => {
      // the target of a write is checked by its own rule (above); a restore of a soft-deleted document is an update
      if (event.operation === 'write') {
        return
      }
      const operation: AccessOperation = event.operation === 'restore' ? 'update' : 'read'
      const decision = await decide(event, operation)
      if (decision === undefined) {
        return
      }
      if (!decision.allowed) {
        // a reference into a collection the user may not read expands to null, the read of the referencing documents goes on
        if (event.operation === 'expand') {
          event.scopes.push(NoDocuments)
          return
        }
        throw refused(operation, event.collectionName)
      }
      if (decision.scope !== undefined) {
        event.scopes.push(decision.scope)
      }
    }, { stage: 'system' }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}
