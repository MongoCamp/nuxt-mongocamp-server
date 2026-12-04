// 3.0.0 (plan 12 phase 20): a server for the read benchmark (bench/read-bench.sh). Starts the core on a port against a new database with
// 10 000 documents (a reference to one of 100 customers), prints the base url, drops the database on SIGINT/SIGTERM.
//   node_modules/.bin/jiti packages/server-core/bench/read-server.ts
import { randomBytes } from 'node:crypto'
import { MongoClient, ObjectId } from 'mongodb'
import { serve } from 'srvx'
import { z } from 'zod'
import { collections, createMongocampServer, defineMongocampCollection } from '../src'

const mongoUrl = process.env.MONGO_URL ?? 'mongodb://localhost:27017'
const database = `mongocamp_bench_${randomBytes(4).toString('hex')}`
const port = Number(process.env.PORT ?? 3911)

const client = new MongoClient(mongoUrl)
await client.connect()
const db = client.db(database)
const customers = Array.from({ length: 100 }, (_, index) => ({ _id: new ObjectId(), name: `customer ${index}`, city: `city ${index % 7}` }))
await db.collection('bench_customers').insertMany(customers)
const orders = Array.from({ length: 10_000 }, (_, index) => ({
  customerId: customers[index % 100]!._id,
  title: `order ${index} with some text to make the document a little larger`,
  qty: index % 17,
  price: (index % 1000) / 10,
  status: index % 3 === 0 ? 'done' : 'open',
  createdAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000),
  tags: ['a', 'b', `t${index % 11}`],
}))
await db.collection('bench_orders').insertMany(orders)

const core = await createMongocampServer({
  env: {},
  connectionUri: mongoUrl,
  configRefresh: false,
  jobs: { enabled: false, refresh: false },
  config: { CONNECTION_DATABASE: database, RESPONSE_COMPRESSION: process.env.RESPONSE_COMPRESSION === 'true', AUTH_HANDLER: 'static', AUTH_USERS: JSON.stringify([{ userId: 'bench', password: 'bench', roles: ['admin'] }]), AUTH_ROLES: JSON.stringify([{ name: 'admin', isAdmin: true, collectionGrants: [] }]) },
})
await core.use(collections([
  defineMongocampCollection({ name: 'bench_customers', schema: z.looseObject({ name: z.string() }), validation: 'off' }),
  defineMongocampCollection({ name: 'bench_orders', schema: z.looseObject({ title: z.string() }), validation: 'off', refs: { customerId: 'bench_customers' } }),
]))
const http = serve({ fetch: core.fetch, port, hostname: '127.0.0.1', silent: true })
await http.ready()
console.log(`READY http://127.0.0.1:${port} ${database}`)

const stop = async () => {
  await http.close(true)
  await core.close()
  await db.dropDatabase()
  await client.close()
  process.exit(0)
}
process.on('SIGINT', () => void stop())
process.on('SIGTERM', () => void stop())
