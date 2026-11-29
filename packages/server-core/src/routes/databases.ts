import type { H3 } from 'h3'
import { instantString } from '../bson/iso-instant'
import { jsonResponse } from '../bson/json'
import { legacyDocument } from '../bson/response'
import { collectionNames, CollectionSeparator } from '../collections/names'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { MongocampError } from '../http/errors'
import { pathParam } from './params'

/** `DatabaseRoutes.scala`: the databases (admins only) and the collections of a database (filtered by the read grants). */
export function registerDatabaseRoutes(app: H3, context: MongocampContext): void {
  const { auth, database } = context

  const databaseInfos = async () => {
    const { databases } = await database.client.db('admin').admin().listDatabases()
    return databases
      .map(entry => ({
        name: entry.name,
        sizeOnDisk: Number(entry.sizeOnDisk ?? 0),
        empty: entry.empty === true,
        fetched: instantString(new Date()),
        map: legacyDocument(entry as unknown as Record<string, unknown>),
      }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  /** MongoDB lists a database once it has a collection; the names are compared like the GET route does. */
  const requireExisting = async (databaseName: string) => {
    const name = databaseName.toLowerCase()
    if (!(await databaseInfos()).some(entry => entry.name.toLowerCase() === name)) {
      throw MongocampError.notFound('database not found')
    }
  }

  app.get('/mongodb/databases', async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse((await databaseInfos()).map(info => info.name))
  })

  app.get('/mongodb/databases/infos', async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse(await databaseInfos())
  })

  app.get('/mongodb/databases/:databaseName', async (event) => {
    await auth.requireAdmin(event.req)
    const name = pathParam(event, 'databaseName').toLowerCase()
    const info = (await databaseInfos()).find(entry => entry.name.toLowerCase() === name)
    if (!info) {
      throw MongocampError.notFound('database not found')
    }
    return jsonResponse(info)
  })

  app.delete('/mongodb/databases/:databaseName', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const databaseName = pathParam(event, 'databaseName')
    // a database that does not exist is 404 like reading it (2.0.0; 1.x answered true)
    await requireExisting(databaseName)
    await database.db(databaseName).dropDatabase()
    context.events.publish('database:drop', { user: admin.user, databaseName })
    return jsonResponse({ value: true })
  })

  app.get('/mongodb/databases/:databaseName/collections', async (event) => {
    const user = await auth.authenticate(event.req)
    const databaseName = pathParam(event, 'databaseName')
    // 404 for an administrator only: every other user cannot find out which databases exist (like collections/info)
    if (user.isAdmin) {
      await requireExisting(databaseName)
    }
    const isDefault = databaseName.toLowerCase() === context.config.string(ConfigKeys.ConnectionDatabase).toLowerCase()
    const names = await collectionNames(database.db(databaseName))
    return jsonResponse(names.filter(name => user.canRead(isDefault ? name : `${databaseName}${CollectionSeparator}${name}`)))
  })
}
