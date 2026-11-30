// 2.4: a Nitro route with the server collection — the caller's rights (its token), validation, behaviours and events as in the API.
// The customer is looked up by name or created, the order refers to it (refs: { customerId: 'playground_customers' }).
import { toErrorResponse } from '@sfxcode/mongocamp-server-core'
import { ObjectId } from 'mongodb'
import { defineHandler } from 'nitro'
import { readBody } from 'nitro/h3'

export default defineHandler(async (event) => {
  try {
    const { customer, qty } = await readBody<{ customer: string, qty: number }>(event) ?? { customer: '', qty: 1 }
    const customers = useMongocampServerCollection('playground_customers', { user: event })
    const orders = useMongocampServerCollection('playground_orders', { user: event })
    const [known] = await customers.find({ filter: { name: customer }, rowsPerPage: 1 })
    const customerId = known?._id ?? (customer ? (await customers.insert({ name: customer })).insertedIds?.[0] : undefined)
    return await orders.insert({ customer, qty, ...(customerId !== undefined ? { customerId: new ObjectId(String(customerId)) } : {}) })
  }
  catch (error) {
    // the error answer of the API (status, message, issues) for the client composables
    return toErrorResponse(error)
  }
})
