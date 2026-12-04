import type { AuthorizedUser } from '../auth/model'
import type { H3, H3Event } from 'h3'
import { jsonResponse } from '../bson/json'
import { copyCollection, copyResponse } from '../collections/copy'
import type { CollectionName } from '../collections/names'
import {
  checkName,
  checkSource,
  collectionNames,
  collectionOf,
  CollectionSeparator,
  databaseOf,
  fullName,
  isReservedName,
  parseCollectionName,
  requireExistingCollection,
  resolveTarget,
} from '../collections/names'
import { checkForCreate, checkForModify, emptyOptions, modifyOptions, readCollectionOptions, readOptions, toCreateCollectionOptions } from '../collections/options'
import { analyzeSchema, columnNames, DefaultSchemaSampleSize, flattenFields, jsonSchemaOf, mongoJsonSchemaOf } from '../collections/schema'
import { collectionStats, removeServerFields, toCollectionStatus } from '../collections/status'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { asObject, optionalBoolean, optionalString, requiredString } from '../http/validate'
import { readScope } from '../documents/scope'
import { bodyFilter } from '../lucene'
import { booleanQuery, filterOptions, intQuery, pathParam, queryParams, readJson, readOptionalJson } from '../http/input'

/**
 * `sampleSize` of the schema routes: 1000 documents by default (2.0.0; 1.x read the whole collection, `/fields` had the parameter
 * `sample size`), 0 for every document (`undefined`), a negative value is a bad request.
 */
function sampleSizeQuery(params: URLSearchParams): number | undefined {
  const size = intQuery(params, 'sampleSize') ?? DefaultSchemaSampleSize
  if (size < 0) {
    throw MongocampError.badRequest('sampleSize has to be 0 (every document) or greater')
  }
  return size === 0 ? undefined : size
}

/** `requiredThreshold` of the suggested validator: the share of the objects a field must be in to be required, 0..1, default 1. */
function requiredThresholdQuery(params: URLSearchParams): number {
  const text = params.get('requiredThreshold')
  if (text === null || text.trim() === '') {
    return 1
  }
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw MongocampError.decodeFailure('query parameter requiredThreshold', 'a number from 0 to 1')
  }
  return value
}

/**
 * `CollectionRoutes.scala`: the collections of the default database (`name`) and of other databases (`database:name`) with the read,
 * write and administrate grants of the user. Aggregate and distinct follow with the documents.
 */
export function registerCollectionRoutes(app: H3, context: MongocampContext): void {
  const { auth, database, config } = context
  const defaultDatabase = () => config.string(ConfigKeys.ConnectionDatabase)
  const systemPrefix = () => config.string(ConfigKeys.AuthPrefix)
  const collectionParam = (event: H3Event) => pathParam(event, 'collectionName')
  const existsIn = async (name: CollectionName) => (await collectionNames(databaseOf(database, name))).includes(name.name)

  app.get('/mongodb/collections', async (event) => {
    const user = await auth.authenticate(event.req)
    return jsonResponse((await collectionNames(database.db())).filter(name => user.canRead(name)))
  })

  // a static route, so it wins over the information of a collection with the name `info`
  app.get('/mongodb/collections/info', async (event) => {
    const user = await auth.authenticate(event.req)
    const params = queryParams(event)
    const names = params.getAll('name')
    const requested = params.get('database')?.trim()
    const otherDatabase = requested && requested.toLowerCase() !== defaultDatabase().toLowerCase() ? requested : undefined
    if (otherDatabase && user.isAdmin) {
      const { databases } = await database.client.db('admin').admin().listDatabases({ nameOnly: true })
      if (!databases.some(entry => entry.name === otherDatabase)) {
        // an administrator may list the databases; for everybody else the existence of a database is not told
        throw MongocampError.notFound('database not found')
      }
    }
    const prefix = otherDatabase ? `${otherDatabase}${CollectionSeparator}` : ''
    const readable = (await collectionNames(otherDatabase ? database.db(otherDatabase) : database.db())).filter(name => user.canRead(prefix + name))
    const wanted = otherDatabase
      ? names.map(parseCollectionName).filter(name => name.database === undefined || name.database === otherDatabase).map(name => name.name)
      : names
    const selected = names.length === 0 ? readable : readable.filter(name => wanted.includes(name))
    const summaries = await Promise.all(selected.map(async (collection) => {
      const name = prefix + collection
      try {
        const status = toCollectionStatus(await collectionStats(database, name))
        return {
          name,
          collectionType: status.collectionType,
          count: status.count,
          size: status.size,
          storageSize: status.storageSize,
          avgObjSize: status.avgObjSize,
          nindexes: status.nindexes,
          totalIndexSize: status.totalIndexSize,
          available: true,
        }
      }
      catch {
        // a collection without statistics (a view)
        return { name, collectionType: 'unknown', count: 0, size: 0, storageSize: 0, avgObjSize: 0, nindexes: 0, totalIndexSize: 0, available: false }
      }
    }))
    return jsonResponse(summaries)
  })

  app.get('/mongodb/collections/:collectionName', async (event) => {
    const collection = collectionParam(event)
    await auth.requireCollection(event.req, collection, 'read')
    await requireExistingCollection(database, collection)
    const includeDetails = booleanQuery(queryParams(event), 'includeDetails', false)
    const status = toCollectionStatus(await collectionStats(database, collection))
    return jsonResponse({ ...status, map: includeDetails ? removeServerFields(status.map) : {} })
  })

  app.get('/mongodb/collections/:collectionName/fields', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    await requireExistingCollection(database, collection)
    return jsonResponse(await columnNames(collectionOf(database, collection), sampleSizeQuery(queryParams(event)) ?? 0, await readScope(context, user, collection, {}, 'schema')))
  })

  app.get('/mongodb/collections/:collectionName/fields/detail', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    await requireExistingCollection(database, collection)
    const params = queryParams(event)
    const analysis = await analyzeSchema(collectionOf(database, collection), intQuery(params, 'depth') ?? 3, sampleSizeQuery(params), await readScope(context, user, collection, {}, 'schema'))
    return jsonResponse(flattenFields(analysis.fields))
  })

  app.get('/mongodb/collections/:collectionName/schema', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    await requireExistingCollection(database, collection)
    const params = queryParams(event)
    const analysis = await analyzeSchema(collectionOf(database, collection), intQuery(params, 'depth') ?? 3, sampleSizeQuery(params), await readScope(context, user, collection, {}, 'schema'))
    return jsonResponse(jsonSchemaOf(collection, analysis))
  })

  app.get('/mongodb/collections/:collectionName/schema/analysis', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    await requireExistingCollection(database, collection)
    const params = queryParams(event)
    return jsonResponse(await analyzeSchema(collectionOf(database, collection), intQuery(params, 'depth') ?? 3, sampleSizeQuery(params), await readScope(context, user, collection, {}, 'schema')))
  })

  // 2.3.0: a $jsonSchema validator from a sample of the data, to start a declaration or the validator of the collection options
  app.get('/mongodb/collections/:collectionName/schema/validator', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    await requireExistingCollection(database, collection)
    const params = queryParams(event)
    const depth = intQuery(params, 'depth') ?? 3
    const analysis = await analyzeSchema(collectionOf(database, collection), depth, sampleSizeQuery(params), await readScope(context, user, collection, {}, 'schema'))
    return jsonResponse(mongoJsonSchemaOf(analysis, { requiredThreshold: requiredThresholdQuery(params), depth }))
  })

  app.delete('/mongodb/collections/:collectionName', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'administrate')
    // a collection that does not exist is 404 (2.0.0, 1.x answered true); a drop by another request in between is no error
    await requireExistingCollection(database, collection)
    await collectionOf(database, collection).drop().catch((error: unknown) => {
      if ((error as { code?: number }).code !== 26) {
        throw error
      }
    })
    context.events.publish('collection:drop', { user: user.user, collectionName: collection })
    return jsonResponse({ value: true })
  })

  app.put('/mongodb/collections/:collectionName', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'administrate')
    const parsed = await readOptionalJson(event)
    const options = parsed === undefined ? emptyOptions : readCollectionOptions(parsed)
    const name = parseCollectionName(collection)
    checkName(name.name, systemPrefix(), 'the name of the collection')
    checkForCreate(options)
    if (await existsIn(name)) {
      throw new MongocampError(`the collection ${fullName(name)} exists`, 409, ErrorCodes.collectionExists)
    }
    await databaseOf(database, name).createCollection(name.name, toCreateCollectionOptions(options))
    context.events.publish('collection:create', { user: user.user, collectionName: fullName(name) })
    return jsonResponse({ name: fullName(name) })
  })

  app.get('/mongodb/collections/:collectionName/options', async (event) => {
    const collection = collectionParam(event)
    await auth.requireCollection(event.req, collection, 'read')
    return jsonResponse(await readOptions(database, collection))
  })

  app.patch('/mongodb/collections/:collectionName/options', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'administrate')
    const options = readCollectionOptions(await readJson(event))
    if (isReservedName(parseCollectionName(collection).name, systemPrefix())) {
      throw MongocampError.badRequest('the collection belongs to the server or to a bucket and cannot be changed here', ErrorCodes.invalidCollectionName)
    }
    checkForModify(options)
    const modified = await modifyOptions(database, collection, options)
    const declared = context.collections.resolve(context, collection)
    if (declared !== undefined && declared.validation !== 'off' && options.validator !== null) {
      context.logger.warn(`[mongocamp] the validator of the declared collection ${declared.databaseName}:${declared.definition.name} was changed by ${user.user.userId}, the next start replaces it with the one of the declaration`)
    }
    context.events.publish('collection:modify', { user: user.user, collectionName: fullName(parseCollectionName(collection)) })
    return jsonResponse(modified)
  })

  /** The checks of rename and copy for the target: write grant, and for an existing target `dropTarget` plus the administrate grant. */
  const checkTarget = async (user: Awaited<ReturnType<typeof auth.authenticate>>, target: CollectionName, dropTarget: boolean): Promise<boolean> => {
    if (!user.canWrite(fullName(target))) {
      throw auth.grantDenied('user not authorized for collection')
    }
    const exists = await existsIn(target)
    if (exists) {
      if (!dropTarget) {
        throw new MongocampError(`the collection ${fullName(target)} exists, send dropTarget true to replace it`, 409, ErrorCodes.collectionExists)
      }
      if (!user.canAdministrate(fullName(target))) {
        throw auth.grantDenied('user not authorized for collection')
      }
    }
    return exists
  }

  app.post('/mongodb/collections/:collectionName/rename', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'administrate')
    const body = asObject(await readJson(event))
    const request = { target: requiredString(body, 'target'), dropTarget: optionalBoolean(body, 'dropTarget') ?? false }
    const source = parseCollectionName(collection)
    checkSource(source, systemPrefix())
    const target = resolveTarget(source, request.target, defaultDatabase(), systemPrefix())
    await checkTarget(user, target, request.dropTarget)
    await collectionOf(database, collection).rename(target.name, { dropTarget: request.dropTarget })
    context.events.publish('collection:rename', { user: user.user, collectionName: fullName(source), newCollectionName: fullName(target) })
    return jsonResponse({ name: fullName(target) })
  })

  // 3.0.0 (security review M2): copy and clear work on every document; with scopes, hidden fields or rules only for administrators
  const requireWhole = async (user: AuthorizedUser, collection: string, what: string) => {
    // 3.1.1: under X-AUTH-ACT-AS the user acted for decides
    if (await context.documents.restricted(user, collection) && !user.acting.canAdministrate(collection)) {
      throw MongocampError.forbidden(`${what} of ${collection} reaches documents or fields this user may not use: it needs the administrate grant`, ErrorCodes.accessDenied)
    }
  }

  app.post('/mongodb/collections/:collectionName/copy', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'read')
    await requireWhole(user, collection, 'copy')
    const body = asObject(await readJson(event))
    const request = {
      target: requiredString(body, 'target'),
      filter: optionalString(body, 'filter'),
      withIndexes: optionalBoolean(body, 'withIndexes') ?? true,
      dropTarget: optionalBoolean(body, 'dropTarget') ?? false,
    }
    const source = parseCollectionName(collection)
    checkSource(source, systemPrefix())
    const target = resolveTarget(source, request.target, defaultDatabase(), systemPrefix())
    // an aggregation with $out on a collection that does not exist would give an empty copy
    if (!(await existsIn(source))) {
      throw new MongocampError(`the collection ${fullName(source)} does not exist`, 404, ErrorCodes.invalidCollectionName)
    }
    const filter = bodyFilter(request.filter, filterOptions(queryParams(event), config, context.collections.refFields(context, collection)))
    const targetExists = await checkTarget(user, target, request.dropTarget)
    // 2.8.0: the own indexes of a declaration go only to a declared target
    const targetDeclared = context.collections.resolve(context, fullName(target)) !== undefined
    const result = await copyCollection(database, source, target, filter, request.withIndexes, targetExists, systemPrefix(), targetDeclared)
    context.events.publish('collection:copy', { user: user.user, collectionName: fullName(source), newCollectionName: fullName(target) })
    return jsonResponse(copyResponse(target, result))
  })

  app.delete('/mongodb/collections/:collectionName/clear', async (event) => {
    const collection = collectionParam(event)
    const user = await auth.requireCollection(event.req, collection, 'write')
    await requireWhole(user, collection, 'clear')
    await requireExistingCollection(database, collection)
    const result = await collectionOf(database, collection).deleteMany({})
    context.events.publish('collection:clear', { user: user.user, collectionName: collection })
    return jsonResponse({ value: result.acknowledged })
  })
}
