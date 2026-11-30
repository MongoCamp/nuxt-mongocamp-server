// #region route
import { toErrorResponse } from '@sfxcode/mongocamp-server-core'
import { ObjectId } from 'mongodb'
import { defineHandler } from 'nitro'
import { readBody } from 'nitro/h3'

interface PlaceOrder {
  name: string
  email: string
  items: Array<{ product: string, qty: number, price: number }>
}

/** Places an order for a customer by email: the customer is created on the first order. */
export default defineHandler(async (event) => {
  try {
    const { name, email, items } = await readBody<PlaceOrder>(event) ?? { name: '', email: '', items: [] }
    // the caller of the request: its grants, the owner rules, validation, timestamps, audit and the hooks apply
    const customers = useMongocampServerCollection('customers', { user: event })
    const orders = useMongocampServerCollection('orders', { user: event })
    const [known] = await customers.find({ filter: { email }, rowsPerPage: 1 })
    const customerId = known?._id ?? (await customers.insert({ name, email })).insertedIds?.[0]
    return await orders.insert({ customerId: new ObjectId(String(customerId)), items, status: 'open' })
  }
  catch (error) {
    // 400 with issues, 403, 409, ... as the API answers them
    return toErrorResponse(error)
  }
})
// #endregion route
