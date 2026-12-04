import type { Schemas } from '../api-types'
import { documentToJson } from '../bson/response'
import { describeAccess, summarizeRule } from './access'
import { systemFields } from './behaviours'
import type { DeclaredCollection, ReferenceTo } from './declarations'

/**
 * What a client needs to know of a declared collection (2.3.0, `GET …/declaration`): the fields it must not send, the version and owner
 * fields, the behaviours, the references in both directions (2.6.0). No schema and no read function: they stay on the server.
 */
export function declarationInfo(declared: DeclaredCollection, referencedBy: ReferenceTo[] = []): Schemas['CollectionDeclaration'] {
  const { behaviours } = declared
  return {
    name: declared.definition.name,
    database: declared.databaseName,
    validation: declared.validation,
    systemFields: systemFields(behaviours).map(entry => entry.path),
    protectedFields: [...behaviours.protectedFields],
    // 2.6.0: the options as index details show them, and where the index comes from
    indexes: declared.indexes.map(index => ({
      name: index.name,
      key: { ...index.key },
      unique: index.options.unique === true,
      sparse: index.options.sparse === true,
      origin: index.origin,
      ...(index.options.partialFilterExpression !== undefined ? { partialFilterExpression: documentToJson(index.options.partialFilterExpression, 'relaxed') } : {}),
      ...(index.softDeleteFilter === true ? { partialFilterFrom: 'softDelete' as const } : {}),
      ...(typeof index.options.expireAfterSeconds === 'number' ? { expireAfterSeconds: index.options.expireAfterSeconds } : {}),
    })),
    // 2.6.0: many is always given (false when neither the schema nor the declaration says an array), and the references to this collection
    refs: declared.refs.map(ref => ({ ...ref, many: ref.many ?? false })),
    referencedBy: referencedBy.map(reference => ({ ...reference })),
    ...(behaviours.timestamps !== undefined ? { timestamps: { ...behaviours.timestamps } } : {}),
    ...(behaviours.owner !== undefined ? { owner: { field: behaviours.owner.field, read: typeof behaviours.owner.read === 'function' ? 'custom' : behaviours.owner.read } } : {}),
    ...(behaviours.softDelete !== undefined ? { softDelete: { ...behaviours.softDelete } } : {}),
    ...(behaviours.versioned !== undefined ? { versioned: { ...behaviours.versioned } } : {}),
    ...(behaviours.audit !== undefined ? { audit: { ...behaviours.audit } } : {}),
    ...(behaviours.search !== undefined ? { search: { fields: { ...behaviours.search.fields }, language: behaviours.search.language ?? 'english' } } : {}),
    ...(behaviours.tenant !== undefined ? { tenant: { field: behaviours.tenant.field, adminBypass: behaviours.tenant.adminBypass } } : {}),
    // 3.0.0: what is embedded into which field (the function stays on the server)
    ...(behaviours.embedding !== undefined ? { embedding: { from: [...behaviours.embedding.from], field: behaviours.embedding.field, dimensions: behaviours.embedding.dimensions, readable: behaviours.embedding.readable } } : {}),
    // 2.11.0: who reads the working copies (the update rule when not given)
    ...(behaviours.drafts !== undefined ? { drafts: { readers: summarizeRule(behaviours.drafts.readers ?? declared.access?.rules.update) } } : {}),
    // 2.10.0: the rules as kinds (all, none, roles, custom); functions stay on the server
    ...(declared.access !== undefined ? { access: describeAccess(declared.access) } : {}),
    // 2.10.0: the names of the views (their pipelines stay on the server)
    ...(declared.views !== undefined ? { views: declared.views.map(view => ({ name: view.name, hasParams: view.definition.params !== undefined, ...(view.definition.description !== undefined ? { description: view.definition.description } : {}) })) } : {}),
  }
}
