/**
 * The source of a Zod schema for a MongoDB `$jsonSchema` (2.10.0, `mongocamp introspect`): the start of a declaration, made of the
 * validator of a collection or of the suggestion of its documents. Objects are loose (fields the sample did not see stay allowed);
 * fields that are not `required` are optional.
 */

type JsonSchema = Record<string, unknown>

const scalar: Record<string, string> = {
  string: 'z.string()',
  int: 'z.number()',
  long: 'z.number()',
  double: 'z.number()',
  decimal: 'z.instanceof(Decimal128)',
  bool: 'z.boolean()',
  date: 'z.date()',
  objectId: 'z.instanceof(ObjectId)',
  null: 'z.null()',
  binData: 'z.instanceof(Binary)',
}

function key(name: string): string {
  return /^[A-Z_$][\w$]*$/i.test(name) ? name : JSON.stringify(name)
}

function typesOf(schema: JsonSchema): string[] {
  const value = schema.bsonType ?? schema.type
  return (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(String)
}

function typeSource(type: string, schema: JsonSchema, indent: string): string {
  if (type === 'object') {
    return objectSource(schema, indent)
  }
  if (type === 'array') {
    const items = schema.items !== null && typeof schema.items === 'object' && !Array.isArray(schema.items) ? schema.items as JsonSchema : {}
    return `z.array(${valueSource(items, indent)})`
  }
  return scalar[type] ?? 'z.unknown()'
}

function valueSource(schema: JsonSchema, indent: string): string {
  // whole numbers are stored as int or long: one number
  const types = [...new Set(typesOf(schema).map(type => (type === 'long' || type === 'double' ? 'int' : type)))]
  if (types.length === 0) {
    return 'z.unknown()'
  }
  const sources = types.map(type => typeSource(type, schema, indent))
  return sources.length === 1 ? sources[0]! : `z.union([${sources.join(', ')}])`
}

function objectSource(schema: JsonSchema, indent: string): string {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : [])
  const inner = `${indent}  `
  const fields = Object.entries(properties).map(([name, property]) => {
    const value = valueSource(property, inner)
    return `${inner}${key(name)}: ${value}${required.has(name) && name !== '_id' ? '' : '.optional()'},`
  })
  return fields.length === 0 ? 'z.looseObject({})' : `z.looseObject({\n${fields.join('\n')}\n${indent}})`
}

/** The imports a schema source needs. */
function imports(source: string): string[] {
  const driver = ['Binary', 'Decimal128', 'ObjectId'].filter(name => source.includes(`z.instanceof(${name})`))
  return [
    ...(driver.length > 0 ? [`import { ${driver.join(', ')} } from 'mongodb'`] : []),
    'import { z } from \'zod\'',
  ]
}

/** A declaration file (`server/mongocamp/<name>.ts`) for a collection with this `$jsonSchema`. */
export function declarationSource(name: string, jsonSchema: JsonSchema, notes: string[] = []): string {
  const schema = objectSource({ ...jsonSchema, properties: { _id: { bsonType: 'objectId' }, ...(jsonSchema.properties as JsonSchema | undefined) } }, '')
  return [
    ...imports(schema),
    '',
    `// made by \`mongocamp introspect\` from the documents and the validator of ${name}: check the types and the optional fields`,
    ...notes.map(note => `// ${note}`),
    `export default defineMongocampCollection({`,
    `  name: ${JSON.stringify(name)},`,
    `  schema: ${schema.split('\n').join('\n  ')},`,
    `  validation: 'warn',`,
    `})`,
    '',
  ].join('\n')
}
