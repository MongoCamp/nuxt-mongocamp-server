import type { Schemas } from '../api-types'
import { systemFields } from './behaviours'
import type { DeclaredCollection } from './declarations'

/**
 * What a client needs to know of a declared collection (2.3.0, `GET …/declaration`): the fields it must not send, the version and owner
 * fields, the behaviours. No schema and no read function: they stay on the server.
 */
export function declarationInfo(declared: DeclaredCollection): Schemas['CollectionDeclaration'] {
  const { behaviours } = declared
  return {
    name: declared.definition.name,
    database: declared.databaseName,
    validation: declared.validation,
    systemFields: systemFields(behaviours).map(entry => entry.path),
    protectedFields: [...behaviours.protectedFields],
    indexes: declared.indexes.map(index => ({ name: index.name, key: { ...index.key }, unique: index.options.unique === true })),
    refs: declared.refs.map(ref => ({ ...ref })),
    ...(behaviours.timestamps !== undefined ? { timestamps: { ...behaviours.timestamps } } : {}),
    ...(behaviours.owner !== undefined ? { owner: { field: behaviours.owner.field, read: typeof behaviours.owner.read === 'function' ? 'custom' : behaviours.owner.read } } : {}),
    ...(behaviours.softDelete !== undefined ? { softDelete: { ...behaviours.softDelete } } : {}),
    ...(behaviours.versioned !== undefined ? { versioned: { ...behaviours.versioned } } : {}),
    ...(behaviours.audit !== undefined ? { audit: { ...behaviours.audit } } : {}),
  }
}
