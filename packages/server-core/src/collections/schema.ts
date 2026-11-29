import type { Collection, Document } from 'mongodb'

/**
 * The analysis of the fields of a collection (`SchemaService.scala`): an aggregation that walks every document up to `depth` levels and
 * counts the types of the values per path, the analysis as a tree, as a flat list and as JSON schema. The pipeline is the one of the
 * Scala server, so the results are the same.
 */

const NameSeparator = '.'
const FieldSplitter = '_/_'
const ArrayItemMark = '[]'
const KeyFieldType = '$$t'
const ObjectName = 'xl'
const ArrayName = 'xa'
const ArrayElementText = '[array element]'

export interface SchemaAnalysisFieldType {
  fieldType: string
  count: number
  percentageOfParent: number
}

export interface SchemaAnalysisField {
  name: string
  fullName: string
  fieldTypes: SchemaAnalysisFieldType[]
  count: number
  percentageOfParent: number
  subFields: SchemaAnalysisField[]
}

export interface SchemaAnalysis {
  count: number
  sample: number
  percentageOfAnalysed: number
  fields: SchemaAnalysisField[]
}

export interface FieldInfo {
  path: string
  types: Array<{ type: string, count: number }>
}

interface AggregationField {
  name: string
  value: string
  level: number
}

type Expression = unknown

function createBranch(caseExpression: Expression, thenExpression: Expression): Expression {
  return { case: caseExpression, then: thenExpression }
}

function createLet(inExpression: Expression, vars: Expression): Expression {
  return { $let: { in: inExpression, vars } }
}

function generateFieldName(fieldName: string): Expression {
  const field = fieldName
    .replaceAll('$$', '')
    .replaceAll(ObjectName, FieldSplitter + ObjectName)
    .replaceAll(ArrayName, FieldSplitter + ArrayName)
    .replaceAll(ArrayItemMark, FieldSplitter + ArrayItemMark)
  const fields = field.split(FieldSplitter).filter(part => part.trim() !== '')
  const parts: string[] = []
  // a function as replacement: in a replacement string `$$` would be a single `$`
  for (const part of fields.map(entry => entry.replaceAll(ObjectName, () => `$$${ObjectName}`))) {
    let name = part
    if (name.startsWith(NameSeparator)) {
      parts.push(NameSeparator)
      name = name.slice(1)
    }
    const endsWithSeparator = name.endsWith(NameSeparator)
    if (endsWithSeparator) {
      name = name.slice(0, -1)
    }
    parts.push(name)
    if (endsWithSeparator) {
      parts.push(NameSeparator)
    }
  }
  if (parts.length === 1) {
    const result = parts[0]!
    return result.startsWith('$$') ? result : `$$${result}`
  }
  return { $concat: parts }
}

function fieldValue(fieldName: string, fieldLevel: number): Expression {
  return { _: null, e: fieldLevel, n: generateFieldName(fieldName), t: KeyFieldType }
}

function addToParents(list: string[], element: string): string[] {
  if (!list.includes(element) || element.toLowerCase() === ArrayItemMark) {
    return list.length === 0 ? [element] : [...list, NameSeparator, element]
  }
  return list
}

function createTypeField(field: AggregationField): Expression {
  const value = field.value.startsWith('$$') ? field.value : `$$${field.value}`
  return { t: { $type: value } }
}

function processField(maxLevel: number, field: AggregationField, parents: string[]): Expression {
  const newParents = addToParents(parents, field.name)
  const name = parents.length === 0 ? field.name : newParents.join('')
  return {
    $switch: {
      branches: [
        createBranch({ $eq: [KeyFieldType, 'string'] }, fieldValue(name, field.level)),
        createBranch({ $eq: [KeyFieldType, 'array'] }, processArrayField(maxLevel, name, field, parents)),
        createBranch({ $eq: [KeyFieldType, 'object'] }, processObjectField(maxLevel, name, field, parents)),
      ],
      default: fieldValue(name, field.level),
    },
  }
}

function processArrayField(maxLevel: number, name: string, field: AggregationField, parents: string[]): Expression {
  const nested = field.level >= maxLevel ? null : { $concatArrays: [[null], processArray(maxLevel, field, parents)] }
  return { _: nested, n: generateFieldName(name), t: KeyFieldType, e: field.level }
}

function processArray(maxLevel: number, field: AggregationField, parents: string[]): Expression {
  const itemVar = `${ArrayName}${field.level}`
  const item: AggregationField = { name: ArrayItemMark, value: itemVar, level: field.level + 1 }
  return {
    $map: {
      as: itemVar,
      in: createLet(processField(maxLevel, item, addToParents(parents, field.name)), createTypeField(item)),
      input: generateFieldName(field.value),
    },
  }
}

function processObjectField(maxLevel: number, name: string, field: AggregationField, parents: string[]): Expression {
  const nested = field.level >= maxLevel
    ? null
    : { $concatArrays: [[null], processObject(maxLevel, field.level + 1, field.value, addToParents(parents, field.name))] }
  return { _: nested, n: generateFieldName(name), t: KeyFieldType, e: field.level }
}

function processObject(maxLevel: number, level: number, objectName: string, parents: string[]): Expression {
  const itemVar = `${ObjectName}${level}`
  const field: AggregationField = { name: `${itemVar}.k`, value: `${itemVar}.v`, level }
  return {
    $map: {
      as: itemVar,
      in: createLet(processField(maxLevel, field, parents), createTypeField(field)),
      input: { $objectToArray: objectName.startsWith('$$') ? objectName : `$$${objectName}` },
    },
  }
}

// `schema_stage11_group.json` of the Scala server; only the branch `bS` is used by the pipeline, the others are kept as they were
const stage11Group: Document = {
  S: {
    $push: {
      $switch: {
        branches: [
          { case: { $eq: ['$_id.sT', 'bS'] }, then: { c: '$c', n: '$_id.n', t: '$_id.t' } },
          {
            case: { $eq: ['$_id.sT', 'vS'] },
            then: {
              ve: {
                a: { $cond: [{ $eq: ['$_id.t', 'bool'] }, { $eq: ['$a', 1] }, '$a'] },
                g: '$g',
                i: { $cond: [{ $eq: ['$_id.t', 'bool'] }, { $eq: ['$i', 1] }, '$i'] },
              },
            },
          },
          { case: { $eq: ['$_id.sT', 'lS'] }, then: { le: { al: '$al', gl: '$gl', il: '$il' } } },
          { case: { $eq: ['$_id.sT', 'fS'] }, then: { cu: '$cu', lF: '$lF', mF: '$mF' } },
          {
            case: { $eq: ['$_id.sT', 'vH'] },
            then: {
              vH: {
                s: '$s',
                ns: '$ns',
                it: '$it',
                end: { $cond: [{ $in: ['$_id.t', ['objectId', 'date']] }, { $add: [new Date(0), { $multiply: ['$end', 1000] }] }, '$end'] },
                sta: { $cond: [{ $in: ['$_id.t', ['objectId', 'date']] }, { $add: [new Date(0), { $multiply: ['$sta', 1000] }] }, '$sta'] },
                r: '$r',
              },
            },
          },
          { case: { $eq: ['$_id.sT', 'lH'] }, then: { lH: { end: '$end', it: '$it', ns: '$ns', r: '$r', s: '$s', sta: '$sta' } } },
          { case: { $eq: ['$_id.sT', 'wH'] }, then: { wH: { it: '$it' } } },
          { case: { $eq: ['$_id.sT', 'hH'] }, then: { hH: { it: '$it' } } },
        ],
        default: null,
      },
    },
  },
  _id: { n: '$_id.n', t: '$_id.t' },
}

export function schemaPipeline(depth: number, sampleSize?: number, scope: Document = {}): Document[] {
  const stages: Document[] = []
  if (Object.keys(scope).length > 0) {
    // the documents the request may read (2.4.0, `document:beforeRead`)
    stages.push({ $match: scope })
  }
  if (sampleSize !== undefined) {
    stages.push({ $sample: { size: sampleSize } })
  }
  stages.push({ $project: { _: processObject(depth, 0, '$$ROOT', []), _id: 0 } })
  for (let level = 0; level <= depth; level += 1) {
    stages.push({ $unwind: { path: '$_', preserveNullAndEmptyArrays: true } })
    stages.push({ $replaceRoot: { newRoot: { $cond: [{ $eq: ['$_', null] }, '$$ROOT', '$_'] } } })
  }
  stages.push(
    { $project: { _: 0 } },
    { $project: { l: '$$REMOVE', n: 1, t: 1, v: '$$REMOVE' } },
    { $group: { _id: { n: '$n', t: '$t' }, c: { $sum: 1 } } },
    { $facet: { bS: [{ $project: { _id: { n: '$_id.n', sT: 'bS', t: '$_id.t' }, c: 1 } }] } },
    { $project: { data: { $concatArrays: ['$bS'] } } },
    { $unwind: '$data' },
    { $replaceRoot: { newRoot: '$data' } },
    { $group: stage11Group },
    { $replaceRoot: { newRoot: { $mergeObjects: '$S' } } },
    { $sort: { t: 1 } },
    { $group: { T: { $push: '$$ROOT' }, _id: { n: '$n' }, c: { $sum: '$c' } } },
    { $project: { T: 1, _id: 0, c: 1, n: '$_id.n' } },
    { $sort: { n: 1 } },
  )
  return stages
}

function numberOf(value: unknown): number {
  if (typeof value === 'number') {
    return value
  }
  if (value && typeof value === 'object' && 'valueOf' in value) {
    return Number((value as { valueOf: () => unknown }).valueOf())
  }
  return 0
}

function emptyField(name = 'ROOT', count = -1): SchemaAnalysisField {
  return { name, fullName: '', fieldTypes: [], count, percentageOfParent: -1, subFields: [] }
}

/** The default sample of the schema routes (2.0.0; 1.x read the whole collection); 0 reads every document. */
export const DefaultSchemaSampleSize = 1000

/** The number of documents from the collection metadata (no scan); a view has no metadata and is counted. */
export async function documentCount(collection: Collection, scope: Document = {}): Promise<number> {
  if (Object.keys(scope).length > 0) {
    return collection.countDocuments(scope)
  }
  try {
    return await collection.estimatedDocumentCount()
  }
  catch {
    return collection.countDocuments()
  }
}

/** The `$sample` size for a collection: none when the sample would hold every document anyway (or for 0, the whole collection). */
function effectiveSample(sampleSize: number | undefined, count: number): number | undefined {
  return sampleSize !== undefined && sampleSize > 0 && sampleSize < count ? sampleSize : undefined
}

export async function analyzeSchema(collection: Collection, depth: number, sampleSize?: number, scope: Document = {}): Promise<SchemaAnalysis> {
  const count = await documentCount(collection, scope)
  const response = await collection.aggregate(schemaPipeline(depth, effectiveSample(sampleSize, count), scope), { allowDiskUse: true, maxTimeMS: 180_000 }).toArray()
  const idEntry = response.find(document => String(document.n).toLowerCase() === '_id')
  const sampled = idEntry ? numberOf(idEntry.c) : -1
  const fields = new Map<string, SchemaAnalysisField>()
  fields.set('ROOT', emptyField('ROOT', sampled))
  for (const document of response) {
    const path = document.n === undefined || document.n === null ? '' : String(document.n)
    let name = path
    let parentName = 'ROOT'
    let percentage = 0
    const fieldCount = numberOf(document.c)
    if (path.includes(NameSeparator)) {
      const names = path.split(NameSeparator)
      name = names[names.length - 1]!
      parentName = names.slice(0, -1).join('.')
    }
    else {
      percentage = fieldCount / sampled
    }
    let parent = fields.get(parentName)
    if (!parent) {
      parent = emptyField(parentName)
      fields.set(parentName, parent)
    }
    if (path.includes(NameSeparator)) {
      percentage = fieldCount / parent.count
    }
    const parentCount = parent.count
    const types = (Array.isArray(document.T) ? document.T as Document[] : []).map((typeDocument) => {
      const typeCount = numberOf(typeDocument.c)
      return { fieldType: String(typeDocument.t ?? ''), count: typeCount, percentageOfParent: typeCount / parentCount }
    })
    const field: SchemaAnalysisField = {
      name: name.replace(ArrayItemMark, ArrayElementText),
      fullName: path,
      fieldTypes: types,
      count: fieldCount,
      percentageOfParent: percentage,
      subFields: [],
    }
    parent.subFields.push(field)
    fields.set(`${parentName}${NameSeparator}${name}`.replace('ROOT.', ''), field)
  }
  return {
    count,
    sample: sampled,
    // both are counts: the share of a sample that is smaller than the collection is a fraction
    // the count of the metadata can be behind the documents for a moment: at most 1
    percentageOfAnalysed: count !== 0 ? Math.min(1, sampled / count) : 0,
    fields: fields.get('ROOT')?.subFields ?? [],
  }
}

/** The fields of the analysis as a flat list: one entry per path (`tags[]` for the elements of an array) with the types of its values. */
export function flattenFields(fields: SchemaAnalysisField[]): FieldInfo[] {
  return fields.flatMap(field => [
    {
      path: field.fullName.replaceAll(NameSeparator + ArrayItemMark, ArrayItemMark),
      types: field.fieldTypes.map(fieldType => ({ type: fieldType.fieldType, count: fieldType.count })),
    },
    ...flattenFields(field.subFields),
  ])
}

export interface JsonSchemaDefinition {
  type: string
  title: string
  additionalProperties: boolean
  required: string[]
  properties: Record<string, Record<string, unknown>>
}

export interface JsonSchema {
  $schema: string
  $ref: string
  definitions: Record<string, JsonSchemaDefinition>
}

interface JsonSchemaFieldType {
  name: string
  pattern?: string
  format?: string
}

/**
 * The JSON schema type of a BSON type (`$type` name) as the document looks in the plain JSON format (`extendedJson=plain`): ObjectIds as
 * 24 hex digits, dates and timestamps as date-time strings, decimals as numbers. Since 2.0.0 every BSON type maps to a type of JSON
 * schema (1.x wrote `objectId`, `bool`, `decimal`, ... as type, which a JSON schema validator refuses); a type without JSON form
 * (MinKey, MaxKey, undefined) is `null`.
 */
const bsonTypes: Record<string, JsonSchemaFieldType> = {
  objectid: { name: 'string', pattern: '^[0-9a-fA-F]{24}$' },
  date: { name: 'string', format: 'date-time' },
  timestamp: { name: 'string', format: 'date-time' },
  int: { name: 'integer' },
  long: { name: 'integer' },
  double: { name: 'number' },
  float: { name: 'number' },
  decimal: { name: 'number' },
  bool: { name: 'boolean' },
  string: { name: 'string' },
  regex: { name: 'string' },
  bindata: { name: 'string' },
  javascript: { name: 'string' },
  javascriptwithscope: { name: 'string' },
  symbol: { name: 'string' },
  dbpointer: { name: 'string' },
  null: { name: 'null' },
  undefined: { name: 'null' },
  minkey: { name: 'null' },
  maxkey: { name: 'null' },
  object: { name: 'object' },
  array: { name: 'array' },
}

function convertFieldType(fieldType: string): JsonSchemaFieldType | undefined {
  return bsonTypes[fieldType.toLowerCase()]
}

/** The schema of a value of the type; a type that is not known gives no condition at all. */
function typeMapping(fieldType: string): Record<string, unknown> {
  const converted = convertFieldType(fieldType)
  if (!converted) {
    return {}
  }
  return {
    type: converted.name,
    ...(converted.pattern !== undefined ? { pattern: converted.pattern } : {}),
    ...(converted.format !== undefined ? { format: converted.format } : {}),
  }
}

function camelCaseObjectName(objectName: string): string {
  return objectName.split(/[^a-z]/i).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('').trim()
}

/**
 * A free name for a definition: the name, else `Name_1`, `Name_2`, ... (the names of `camelCaseObjectName` have no `_` or digits, so a
 * `_n` at the end is always the counter; 1.x wrote `Name}_1`).
 */
function getObjectName(objectName: string, definitions: Map<string, JsonSchemaDefinition | null>): string {
  if (!definitions.has(objectName)) {
    return objectName
  }
  for (let counter = 1; ; counter += 1) {
    const candidate = `${objectName}_${counter}`
    if (!definitions.has(candidate)) {
      return candidate
    }
  }
}

/**
 * The alternatives of a field with several types, written as `anyOf` (2.0.0; 1.x wrote `oneOf`, which a value that fits two of them
 * fails: an integer is also a number, an ISO date string also a string).
 */
function anyOfMapping(field: SchemaAnalysisField, objectName: string, definitions: Map<string, JsonSchemaDefinition | null>): Array<Record<string, unknown>> {
  const mappings = field.fieldTypes.map((fieldType) => {
    const type = fieldType.fieldType.toLowerCase()
    if (type === 'array') {
      const itemType = field.subFields.find(sub => sub.name.toLowerCase() === ArrayElementText)?.fieldTypes[0]?.fieldType ?? 'Error'
      return typeMapping(itemType)
    }
    if (type === 'object') {
      addDefinitions(definitions, objectName, field.subFields)
      return { $ref: `#/definitions/${objectName}` }
    }
    return typeMapping(fieldType.fieldType)
  })
  const seen = new Set<string>()
  return mappings.filter((mapping) => {
    const key = JSON.stringify(mapping)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

function addDefinitions(definitions: Map<string, JsonSchemaDefinition | null>, objectName: string, fields: SchemaAnalysisField[]): void {
  definitions.set(objectName, null)
  const required: string[] = []
  const properties: Record<string, Record<string, unknown>> = {}
  for (const field of fields) {
    const property: Record<string, unknown> = {}
    // the definition of an object is added where it is referenced (object, array items, anyOf); 1.x added it here a second time, which
    // gave the nested objects new names (`Item}_1`) and definitions nothing referenced
    const fieldObjectName = getObjectName(camelCaseObjectName(field.name), definitions)
    if (field.percentageOfParent === 1) {
      required.push(field.name)
    }
    if (field.fieldTypes.length === 1) {
      const fieldType = field.fieldTypes[0]!
      Object.assign(property, typeMapping(fieldType.fieldType))
      const type = fieldType.fieldType.toLowerCase()
      if (type === 'array') {
        const subField = field.subFields[0]
        let items: Record<string, unknown>
        if (subField && subField.fieldTypes.length === 1) {
          if (subField.fieldTypes[0]!.fieldType.toLowerCase() === 'object') {
            addDefinitions(definitions, fieldObjectName, subField.subFields)
            items = { $ref: `#/definitions/${fieldObjectName}` }
          }
          else {
            items = typeMapping(subField.fieldTypes[0]!.fieldType)
          }
        }
        else {
          // the types of the elements (1.x took the types of the array itself: every element had to be an object)
          items = subField ? { anyOf: anyOfMapping(subField, fieldObjectName, definitions) } : {}
        }
        Object.assign(property, { type: 'array', items })
      }
      else if (type === 'object') {
        addDefinitions(definitions, fieldObjectName, field.subFields)
        Object.assign(property, { $ref: `#/definitions/${fieldObjectName}` })
      }
    }
    else {
      property.anyOf = anyOfMapping(field, fieldObjectName, definitions)
    }
    properties[field.name] = property
  }
  definitions.set(objectName, { type: 'object', title: objectName, additionalProperties: false, required, properties })
}

export function jsonSchemaOf(collectionName: string, analysis: SchemaAnalysis): JsonSchema {
  const objectName = camelCaseObjectName(collectionName)
  const definitions = new Map<string, JsonSchemaDefinition | null>()
  addDefinitions(definitions, objectName, analysis.fields)
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $ref: `#/definitions/${objectName}`,
    definitions: Object.fromEntries([...definitions].filter((entry): entry is [string, JsonSchemaDefinition] => entry[1] !== null)),
  }
}

/** The names of the fields of a collection (driver `MongoDAO.columnNames`), from a sample of `sampleSize` documents if it is > 0. */
export async function columnNames(collection: Collection, sampleSize = 0, scope: Document = {}): Promise<string[]> {
  const sample = sampleSize > 0 ? effectiveSample(sampleSize, await documentCount(collection, scope)) : undefined
  const pipeline: Document[] = [
    ...(Object.keys(scope).length > 0 ? [{ $match: scope }] : []),
    ...(sample !== undefined ? [{ $sample: { size: sample } }] : []),
    { $project: { tempArray: { $objectToArray: '$$ROOT' } } },
    { $unwind: '$tempArray' },
    { $group: { _id: '_id', keySet: { $addToSet: '$tempArray.k' } } },
  ]
  const [result] = await collection.aggregate(pipeline, { allowDiskUse: true }).toArray()
  return Array.isArray(result?.keySet) ? (result.keySet as unknown[]).map(String) : []
}

/** The `$type` names of the analysis as `bsonType` of a `$jsonSchema` validator (unknown or deprecated ones give no condition). */
const validatorBsonTypes: Record<string, string> = {
  objectid: 'objectId',
  string: 'string',
  int: 'int',
  long: 'long',
  double: 'double',
  decimal: 'decimal',
  bool: 'bool',
  date: 'date',
  timestamp: 'timestamp',
  null: 'null',
  object: 'object',
  array: 'array',
  bindata: 'binData',
  regex: 'regex',
  javascript: 'javascript',
  minkey: 'minKey',
  maxkey: 'maxKey',
}

export interface SuggestedValidator {
  /** Usable as it is as `validator` of the collection options or of a declaration. */
  validator: { $jsonSchema: Record<string, unknown> }
  /** The number of documents of the collection and of the sample the suggestion is made of. */
  count: number
  sample: number
  warnings: string[]
}

/**
 * A `$jsonSchema` validator from the analysis of a collection (2.3.0, to start a declaration from existing data): the BSON types seen per
 * field (`int` and `long` always together: the API stores whole numbers as `long`, schemas write them as `int`), nested objects and the
 * items of arrays, and `required` for the fields that are in at least `requiredThreshold` (0..1) of the objects they belong to. It describes
 * the sample: rare values that the sample missed are refused by it.
 */
export function mongoJsonSchemaOf(analysis: SchemaAnalysis, options: { requiredThreshold?: number, depth?: number } = {}): SuggestedValidator {
  const threshold = options.requiredThreshold ?? 1
  const warnings: string[] = []
  if (analysis.sample < analysis.count) {
    warnings.push(`made of a sample of ${analysis.sample} of ${analysis.count} documents, values that are not in the sample are refused`)
  }
  const unknownTypes = new Set<string>()
  const notAnalysed: string[] = []

  const objectSchema = (fields: SchemaAnalysisField[], objectCount: number): Record<string, unknown> => {
    const properties: Record<string, unknown> = {}
    const required: string[] = []
    for (const field of fields) {
      properties[field.name] = fieldSchema(field)
      if (objectCount > 0 && field.count / objectCount >= threshold) {
        required.push(field.name)
      }
    }
    return { ...(fields.length > 0 ? { properties } : {}), ...(required.length > 0 ? { required } : {}) }
  }

  const fieldSchema = (field: SchemaAnalysisField): Record<string, unknown> => {
    const types = new Set<string>()
    for (const fieldType of field.fieldTypes) {
      const bsonType = validatorBsonTypes[fieldType.fieldType.toLowerCase()]
      if (bsonType === undefined) {
        unknownTypes.add(fieldType.fieldType)
      }
      else {
        types.add(bsonType)
        if (bsonType === 'int' || bsonType === 'long') {
          types.add('int').add('long')
        }
      }
    }
    if (types.size === 0) {
      return {}
    }
    const ordered = [...types].sort()
    const schema: Record<string, unknown> = { bsonType: ordered.length === 1 ? ordered[0] : ordered }
    const element = field.subFields.find(sub => sub.name === ArrayElementText)
    const objectFields = field.subFields.filter(sub => sub.name !== ArrayElementText)
    if (types.has('object')) {
      const objectCount = field.fieldTypes.find(fieldType => fieldType.fieldType.toLowerCase() === 'object')?.count ?? 0
      if (objectFields.length === 0 && objectCount > 0) {
        notAnalysed.push(field.fullName)
      }
      Object.assign(schema, objectSchema(objectFields, objectCount))
    }
    if (types.has('array') && element !== undefined) {
      schema.items = fieldSchema(element)
    }
    return schema
  }

  const jsonSchema = { bsonType: 'object', ...objectSchema(analysis.fields, analysis.sample) }
  if (unknownTypes.size > 0) {
    warnings.push(`types without validator form are not checked: ${[...unknownTypes].sort().join(', ')}`)
  }
  if (notAnalysed.length > 0) {
    warnings.push(`objects without analysed fields (empty, or deeper than depth${options.depth !== undefined ? ` ${options.depth}` : ''}) are not checked inside: ${notAnalysed.sort().join(', ')}`)
  }
  return { validator: { $jsonSchema: jsonSchema }, count: analysis.count, sample: analysis.sample, warnings }
}
