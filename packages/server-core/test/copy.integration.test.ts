import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { copyCollection, copyResponse } from '../src/collections/copy'
import { ConfigStore } from '../src/config/store'
import { MongocampDatabase } from '../src/database'

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const config = new ConfigStore({ env: { CONNECTION_DATABASE: `mongocamp_unit_${randomBytes(4).toString('hex')}` } })
const database = new MongocampDatabase(config, { connectionUri: mongoUrl })
const names = (await import('../src/collections/names'))

beforeAll(async () => {
  await database.connect()
  await database.db().collection('source').insertMany([{ n: 1 }, { n: 2 }, { n: 3 }])
  await database.db().collection('source').createIndex({ n: 1 }, { name: 'n_1', unique: true })
})

afterAll(async () => {
  await database.db().dropDatabase()
  await database.close()
})

const temporary = async () => (await names.collectionNames(database.db())).filter(name => name.startsWith('mc_copy_'))

describe('copy of a collection', () => {
  it('copies the documents of a filter with the indexes, and leaves no temporary collection', async () => {
    const result = await copyCollection(database, { name: 'source' }, { name: 'copied' }, { n: { $gte: 2 } }, true, false, 'mc_')
    expect(result).toEqual({ count: 2, indexes: 1, skippedIndexes: 0 })
    expect(copyResponse({ name: 'copied' }, result)).toEqual({ name: 'copied', count: 2, indexes: 1, skippedIndexes: 0 })
    expect((await database.db().collection('copied').indexes()).map(index => index.name).sort()).toEqual(['_id_', 'n_1'])
    expect(await temporary()).toEqual([])
  })

  it('creates the target for an empty result, without indexes when not asked', async () => {
    expect(await copyCollection(database, { name: 'source' }, { name: 'empty' }, { n: 99 }, false, false, 'mc_')).toEqual({ count: 0, indexes: 0, skippedIndexes: 0 })
    expect(await names.collectionNames(database.db())).toContain('empty')
  })

  it('copies the own indexes of a declaration only to a declared target (2.8.0)', async () => {
    const owned = database.db().collection('owned')
    await owned.insertMany([{ n: 1, createdBy: 'a' }])
    await owned.createIndex({ createdBy: 1 }, { name: 'mongocamp_idx_createdBy_1' })
    await owned.createIndex({ n: 1 }, { name: 'n_1' })
    const undeclared = await copyCollection(database, { name: 'owned' }, { name: 'ownedCopy' }, {}, true, false, 'mc_')
    expect(undeclared).toEqual({ count: 1, indexes: 1, skippedIndexes: 1 })
    expect((await database.db().collection('ownedCopy').indexes()).map(index => index.name).sort()).toEqual(['_id_', 'n_1'])
    const declared = await copyCollection(database, { name: 'owned' }, { name: 'ownedDeclared' }, {}, true, false, 'mc_', true)
    expect(declared).toEqual({ count: 1, indexes: 2, skippedIndexes: 0 })
    expect((await database.db().collection('ownedDeclared').indexes()).map(index => index.name).sort()).toEqual(['_id_', 'mongocamp_idx_createdBy_1', 'n_1'])
    // without indexes nothing is skipped either
    expect(await copyCollection(database, { name: 'owned' }, { name: 'ownedPlain' }, {}, false, false, 'mc_')).toEqual({ count: 1, indexes: 0, skippedIndexes: 0 })
  })

  it('leaves an existing target alone unless it is replaced, and drops the temporary collection on a failure', async () => {
    await expect(copyCollection(database, { name: 'source' }, { name: 'copied' }, {}, false, false, 'mc_')).rejects.toThrow()
    expect(await database.db().collection('copied').countDocuments()).toBe(2)
    expect(await temporary()).toEqual([])
    expect(await copyCollection(database, { name: 'source' }, { name: 'copied' }, {}, false, true, 'mc_')).toEqual({ count: 3, indexes: 0, skippedIndexes: 0 })
  })
})
