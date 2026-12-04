import type { Document } from 'mongodb'
import type { ResolvedBehaviours } from './behaviours'
import { resolveBehaviours, systemFields } from './behaviours'
import type { MongocampCollectionDefinition } from './declarations'

/**
 * The `$jsonSchema` validator of MongoDB for a declared collection (2.3.0), converted from the JSON Schema that its Standard Schema library
 * exports (Standard JSON Schema, `~standard.jsonSchema.output`): the stored shape of the documents.
 *
 * MongoDB knows draft 4 with `bsonType` and without some keywords, and the documents hold BSON values:
 * - `integer` is `int`, `long` or a whole `double` (the API stores whole numbers as `long`, the driver writes the numbers of a schema as
 *   `int`, or as `double` outside the int32 range), `number` any of `double`, `int`, `long`, `decimal`;
 * - dates and ObjectIds have no JSON Schema form: the libraries are asked to mark them (`x-bsonType`, Zod `override`, ArkType `fallback`),
 *   Zod is asked not to throw on other values without JSON form (`unrepresentable: 'any'`, no constraint then);
 * - `$ref`s are inlined, `const` becomes `enum`, the numeric `exclusiveMinimum` of newer drafts the boolean of draft 4, `prefixItems` the
 *   `items` list; annotations (`$schema`, `default`, `format`, `examples`, ...) are dropped, other keywords MongoDB does not know are
 *   dropped with a warning (the validator is then looser than the schema);
 * - `_id` is always allowed, also with `additionalProperties: false`.
 *
 * A declaration with `validator` uses that instead; a schema without JSON Schema export (e.g. Valibot without its converter) gets none.
 */

export interface ConversionResult {
  /** The `$jsonSchema` (the value, without the `$jsonSchema` key); undefined when the schema has no JSON Schema form. */
  jsonSchema: Document | undefined
  warnings: string[]
}

type Schema = Record<string, unknown>

/** The BSON type of a class whose instances a schema expects (by name: the classes of `bson` and of `mongodb` are the same, copies are not). */
const bsonTypeOfClass: Record<string, string> = {
  ObjectId: 'objectId',
  Date: 'date',
  Decimal128: 'decimal',
  Long: 'long',
  Binary: 'binData',
  Timestamp: 'timestamp',
  BSONRegExp: 'regex',
}

const BsonTypeMarker = 'x-bsonType'

interface ZodOverrideContext {
  zodSchema?: { _zod?: { def?: { type?: string }, bag?: { Class?: { name?: string } } } }
  jsonSchema: Schema
}

interface ArkTypeFallbackContext {
  code?: string
  base?: Schema
  proto?: { name?: string }
}

/** The options of the libraries that mark the BSON values without JSON form; every library reads only its own. */
export const bsonMarkerOptions = {
  // Zod: no error for values without JSON form, mark dates and the BSON classes of z.instanceof
  unrepresentable: 'any',
  override: (context: ZodOverrideContext) => {
    const zod = context.zodSchema?._zod
    const bsonType = zod?.def?.type === 'date' ? 'date' : zod?.def?.type === 'custom' ? bsonTypeOfClass[zod.bag?.Class?.name ?? ''] : undefined
    if (bsonType !== undefined) {
      context.jsonSchema[BsonTypeMarker] = bsonType
    }
  },
  // ArkType: dates and the BSON classes of type.instanceOf
  fallback: (context: ArkTypeFallbackContext) => {
    const bsonType = context.code === 'date' ? 'date' : context.code === 'proto' ? bsonTypeOfClass[context.proto?.name ?? ''] : undefined
    return bsonType !== undefined ? { ...context.base, [BsonTypeMarker]: bsonType } : (context.base ?? {})
  },
}

interface JsonSchemaExport {
  output: (options: { target: string, libraryOptions?: Record<string, unknown> }) => Record<string, unknown>
}

/**
 * The `$jsonSchema` of a declaration: its `validator`, else converted from the JSON Schema of its schema; with the fields of its behaviours
 * added (2.3.0, see `withSystemFields`) unless `systemFields: false`.
 */
export function validatorOf(definition: MongocampCollectionDefinition, options: { systemFields?: boolean } = {}): ConversionResult {
  const result = schemaValidatorOf(definition)
  if (options.systemFields === false || result.jsonSchema === undefined) {
    return result
  }
  return { ...result, jsonSchema: withSystemFields(result.jsonSchema, resolveBehaviours(definition)) }
}

/** The BSON type of a field of a behaviour, by the option that names it. */
function systemFieldType(by: string): string | string[] {
  if (by === 'timestamps.createdBy' || by === 'timestamps.updatedBy' || by === 'owner.field') {
    return 'string'
  }
  if (by === 'drafts.status' || by === 'drafts.publishedBy') {
    return 'string'
  }
  if (by === 'drafts.draft') {
    return 'object'
  }
  if (by === 'drafts.replace') {
    return 'bool'
  }
  // 3.0.0: the value of the tenant function (a text, an ObjectId or a number); was typed as a date before, which the 2.x default `warn`
  // only logged
  // 3.2.0: the vector of the embedding and the hash of its text
  if (by === 'embedding.field') {
    return 'array'
  }
  if (by === 'embedding.hash') {
    return 'string'
  }
  if (by === 'tenant.field') {
    return ['string', 'objectId', 'int', 'long']
  }
  return by === 'versioned.field' ? ['int', 'long'] : 'date'
}

function isObjectSchema(value: unknown): value is Document {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * A copy of a `$jsonSchema` with the fields of the behaviours as typed properties (nested objects for dot paths), so a validator with
 * `additionalProperties: false` lets them through and refuses wrong types. They are not required: documents stored before the behaviour was
 * switched on stay valid.
 */
export function withSystemFields(jsonSchema: Document, behaviours: ResolvedBehaviours): Document {
  const fields = systemFields(behaviours)
  if (fields.length === 0) {
    return jsonSchema
  }
  const root: Document = structuredClone(jsonSchema)
  for (const { path, by } of fields) {
    const segments = path.split('.')
    let current = root
    for (const segment of segments.slice(0, -1)) {
      const properties: Document = isObjectSchema(current.properties) ? current.properties : (current.properties = {})
      if (!isObjectSchema(properties[segment])) {
        properties[segment] = { bsonType: 'object' }
      }
      current = properties[segment] as Document
    }
    const properties: Document = isObjectSchema(current.properties) ? current.properties : (current.properties = {})
    properties[segments.at(-1)!] = { bsonType: systemFieldType(by) }
  }
  return root
}

/** The `$jsonSchema` of the schema (or the explicit validator) of a declaration, without the fields of behaviours. */
function schemaValidatorOf(definition: MongocampCollectionDefinition): ConversionResult {
  if (definition.validator !== undefined) {
    const explicit = definition.validator.$jsonSchema
    return { jsonSchema: (explicit !== undefined ? explicit : definition.validator) as Document, warnings: [] }
  }
  const exported = (definition.schema['~standard'] as { jsonSchema?: JsonSchemaExport }).jsonSchema
  if (exported === undefined || typeof exported.output !== 'function') {
    return { jsonSchema: undefined, warnings: [`the schema (${definition.schema['~standard'].vendor}) has no JSON Schema export, MongoDB gets no validator; set validator in the declaration`] }
  }
  let jsonSchema: Record<string, unknown>
  try {
    jsonSchema = exported.output({ target: 'draft-2020-12', libraryOptions: bsonMarkerOptions })
  }
  catch (error) {
    return { jsonSchema: undefined, warnings: [`the schema (${definition.schema['~standard'].vendor}) cannot be exported as JSON Schema, MongoDB gets no validator: ${error instanceof Error ? error.message : String(error)}`] }
  }
  return toMongoJsonSchema(jsonSchema)
}

const MaxRefDepth = 32

const numberTypes = ['double', 'int', 'long', 'decimal']
const integerTypes = ['int', 'long', 'double']
const jsonToBsonType: Record<string, string[]> = {
  string: ['string'],
  number: numberTypes,
  integer: integerTypes,
  boolean: ['bool'],
  object: ['object'],
  array: ['array'],
  null: ['null'],
}

/** Keywords of MongoDB's `$jsonSchema` that are taken over as they are. */
const kept = new Set([
  'title',
  'description',
  'enum',
  'minimum',
  'maximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
])
/** Annotations without meaning for the validation, dropped silently. */
const annotations = new Set([
  '$schema',
  '$id',
  '$comment',
  '$defs',
  'definitions',
  'default',
  'examples',
  'format',
  'readOnly',
  'writeOnly',
  'deprecated',
  'contentEncoding',
  'contentMediaType',
  BsonTypeMarker,
])

function isSchema(value: unknown): value is Schema {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Converts a JSON Schema (draft 2020-12 or 07) of the documents to a `$jsonSchema` of MongoDB. */
export function toMongoJsonSchema(root: Record<string, unknown>): ConversionResult {
  const warnings: string[] = []
  const definitions = { ...(isSchema(root.definitions) ? root.definitions : {}), ...(isSchema(root.$defs) ? root.$defs : {}) }

  const resolve = (ref: string): Schema | undefined => {
    const match = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref)
    const found = match ? definitions[decodeURIComponent(match[1]!).replace(/~1/g, '/').replace(/~0/g, '~')] : ref === '#' ? root : undefined
    return isSchema(found) ? found : undefined
  }

  const convert = (node: unknown, path: string, depth: number): Schema => {
    if (node === true || node === undefined) {
      return {}
    }
    if (node === false) {
      return { not: {} }
    }
    if (!isSchema(node)) {
      warnings.push(`${path || '(root)'}: not a schema, no constraint`)
      return {}
    }
    if (typeof node.$ref === 'string') {
      const target = depth < MaxRefDepth ? resolve(node.$ref) : undefined
      if (target === undefined) {
        warnings.push(`${path || '(root)'}: ${depth < MaxRefDepth ? `unknown $ref ${node.$ref}` : 'recursive schema cut'}, no constraint`)
        return {}
      }
      const { $ref: _ref, ...rest } = node
      return convert({ ...target, ...rest }, path, depth + 1)
    }
    const result: Schema = {}
    const marker = node[BsonTypeMarker]
    if (typeof marker === 'string') {
      result.bsonType = marker
    }
    else if (node.type !== undefined) {
      const types = (Array.isArray(node.type) ? node.type : [node.type]).map(String)
      const bsonTypes = [...new Set(types.flatMap(type => jsonToBsonType[type] ?? []))]
      for (const type of types.filter(type => jsonToBsonType[type] === undefined)) {
        warnings.push(`${path || '(root)'}: unknown type ${type} dropped`)
      }
      if (bsonTypes.length > 0) {
        result.bsonType = bsonTypes.length === 1 ? bsonTypes[0] : bsonTypes
      }
      // only whole numbers, also when stored as double; a schema that allows other numbers too keeps them
      if (types.includes('integer') && !types.includes('number') && node.multipleOf === undefined) {
        result.multipleOf = 1
      }
    }
    for (const [key, value] of Object.entries(node)) {
      const at = path === '' ? key : `${path}.${key}`
      switch (key) {
        case 'type':
        case '$ref':
          break
        case 'const':
          result.enum = [value]
          break
        case 'exclusiveMinimum':
        case 'exclusiveMaximum':
          if (typeof value === 'number') {
            result[key === 'exclusiveMinimum' ? 'minimum' : 'maximum'] = value
            result[key] = true
          }
          else if (value === true) {
            result[key] = true
          }
          break
        case 'properties':
          if (isSchema(value)) {
            result.properties = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, convert(child, path === '' ? name : `${path}.${name}`, depth)]))
          }
          break
        case 'patternProperties':
          if (isSchema(value)) {
            result.patternProperties = Object.fromEntries(Object.entries(value).map(([pattern, child]) => [pattern, convert(child, `${at}.${pattern}`, depth)]))
          }
          break
        case 'required':
          if (Array.isArray(value) && value.length > 0) {
            result.required = [...value]
          }
          break
        case 'additionalProperties':
          result.additionalProperties = typeof value === 'boolean' ? value : convert(value, `${path}.*`, depth)
          break
        case 'items':
          if (Array.isArray(value)) {
            result.items = value.map((child, index) => convert(child, `${path}.${index}`, depth))
          }
          else if (Array.isArray(node.prefixItems)) {
            // draft 2020-12: items after the prefix
            result.additionalItems = typeof value === 'boolean' ? value : convert(value, `${path}.*`, depth)
          }
          else {
            result.items = convert(value, `${path}.*`, depth)
          }
          break
        case 'prefixItems':
          if (Array.isArray(value)) {
            result.items = value.map((child, index) => convert(child, `${path}.${index}`, depth))
          }
          break
        case 'additionalItems':
          result.additionalItems = typeof value === 'boolean' ? value : convert(value, `${path}.*`, depth)
          break
        case 'anyOf':
        case 'oneOf':
        case 'allOf':
          if (Array.isArray(value)) {
            result[key] = value.map(child => convert(child, path, depth))
          }
          break
        case 'not':
          result.not = convert(value, path, depth)
          break
        case 'dependencies':
          if (isSchema(value)) {
            result.dependencies = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, Array.isArray(child) ? child : convert(child, `${at}.${name}`, depth)]))
          }
          break
        default:
          if (kept.has(key)) {
            result[key] = value
          }
          else if (!annotations.has(key)) {
            warnings.push(`${path || '(root)'}: ${key} is not supported by MongoDB and was dropped`)
          }
      }
    }
    return result
  }

  const jsonSchema = convert(root, '', 0)
  if (jsonSchema.bsonType === undefined) {
    jsonSchema.bsonType = 'object'
  }
  if (jsonSchema.additionalProperties === false) {
    const properties = isSchema(jsonSchema.properties) ? jsonSchema.properties : {}
    if (properties._id === undefined) {
      jsonSchema.properties = { _id: {}, ...properties }
    }
  }
  return { jsonSchema, warnings }
}
