// 3.0: the global types of the declared collections in server code (MongocampDocument, MongocampExpanded). Type checks only, not part of
// the app (no Nitro directory); `pnpm typecheck` checks them.
import type { ObjectId } from 'mongodb'

declare const order: MongocampDocument<'playground_orders'>
declare const expanded: MongocampExpanded<'playground_orders', 'customerId'>

const id: ObjectId = order._id
const customer: string = order.customer
const customerName: string | undefined = expanded.customerId?.name
// @ts-expect-error playground_orders has no field total
const missing = order.total

export const checks = [id, customer, customerName, missing]
