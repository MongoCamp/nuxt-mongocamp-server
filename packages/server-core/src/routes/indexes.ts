import type { H3, H3Event } from 'h3'
import type { Schemas } from '../api-types'
import { jsonResponse } from '../bson/json'
import { collectionOf, requireExistingCollection } from '../collections/names'
import type { MongocampContext } from '../context'
import { MongocampError } from '../http/errors'
import { createOptions, expireAfterSeconds, indexInfo, indexUsage, keysDocument, mongoIndex, readIndexCreateRequest, readIndexOptions } from '../indexes/indexes'
import { booleanQuery, pathParam, queryParams, readJson, readOptionalJson } from '../http/input'

/** `IndexRoutes.scala`: the indexes of a collection, all with the administrate grant. */
export function registerIndexRoutes(app: H3, context: MongocampContext): void {
  const { auth, database } = context
  const base = '/mongodb/collections/:collectionName/index'

  /** The collection of the path after the administrate check. */
  const administrated = async (event: H3Event) => {
    const collection = pathParam(event, 'collectionName')
    await auth.requireCollection(event.req, collection, 'administrate')
    return collectionOf(database, collection)
  }
  /** An optional JSON body (`Option[IndexOptionsRequest]`). */
  const optionalOptions = async (event: H3Event) => {
    const body = await readOptionalJson(event)
    return body === undefined ? undefined : readIndexOptions(body)
  }
  const created = (name: string) => jsonResponse({ name } satisfies Schemas['IndexCreateResponse'])

  app.get(base, async (event) => {
    const collection = await administrated(event)
    return jsonResponse((await collection.listIndexes().toArray()).map(mongoIndex))
  })

  app.get(`${base}/stats`, async (event) => {
    const collection = await administrated(event)
    // $indexStats gives no documents for a collection that does not exist
    await requireExistingCollection(database, pathParam(event, 'collectionName'))
    // the stage $indexStats is denied for the clients because its result names the server; here its address is left out
    const stats = await collection.aggregate([{ $indexStats: {} }]).toArray()
    return jsonResponse(stats.map(indexUsage))
  })

  app.get(`${base}/details`, async (event) => {
    const collection = await administrated(event)
    return jsonResponse((await collection.listIndexes().toArray()).map(indexInfo))
  })

  /** The index of the path, a 404 with the code of MongoDB IndexNotFound when the collection has none of this name. */
  const existingIndex = async (event: H3Event) => {
    const collection = await administrated(event)
    const name = pathParam(event, 'indexName')
    const index = (await collection.listIndexes().toArray()).find(entry => entry.name === name)
    if (!index) {
      throw MongocampError.notFound(`index not found with name [${name}]`, 27)
    }
    return { collection, name, index }
  }

  app.get(`${base}/:indexName`, async (event) => {
    // 404 like dropping a missing index; 1.x answered 200 null
    return jsonResponse(mongoIndex((await existingIndex(event)).index))
  })

  app.put(base, async (event) => {
    const collection = await administrated(event)
    const request = readIndexCreateRequest(await readJson(event))
    const keys = keysDocument(request.keys, request.orderedKeys)
    return created(await collection.createIndex(keys, createOptions(request.options)))
  })

  app.put(`${base}/field/:fieldName`, async (event) => {
    const collection = await administrated(event)
    const ascending = booleanQuery(queryParams(event), 'sortAscending', true)
    const options = createOptions(await optionalOptions(event))
    return created(await collection.createIndex({ [pathParam(event, 'fieldName')]: ascending ? 1 : -1 }, options))
  })

  app.put(`${base}/field/:fieldName/unique`, async (event) => {
    const collection = await administrated(event)
    const params = queryParams(event)
    const name = params.get('name')
    const options = { unique: true, ...(name ? { name } : {}) }
    return created(await collection.createIndex({ [pathParam(event, 'fieldName')]: booleanQuery(params, 'sortAscending', true) ? 1 : -1 }, options))
  })

  app.put(`${base}/field/:fieldName/:duration/expiring`, async (event) => {
    const collection = await administrated(event)
    const params = queryParams(event)
    const name = params.get('name')
    const options = { expireAfterSeconds: expireAfterSeconds(pathParam(event, 'duration')), ...(name ? { name } : {}) }
    return created(await collection.createIndex({ [pathParam(event, 'fieldName')]: booleanQuery(params, 'sortAscending', true) ? 1 : -1 }, options))
  })

  app.put(`${base}/field/:fieldName/text`, async (event) => {
    const collection = await administrated(event)
    const options = createOptions(await optionalOptions(event))
    return created(await collection.createIndex({ [pathParam(event, 'fieldName')]: 'text' }, options))
  })

  app.delete(`${base}/:indexName`, async (event) => {
    // MongoDB 9.0 drops a missing index without an error, so the 404 is checked here for every server version
    const { collection, name } = await existingIndex(event)
    await collection.dropIndex(name)
    return jsonResponse({ dropped: true } satisfies Schemas['IndexDropResponse'])
  })
}
