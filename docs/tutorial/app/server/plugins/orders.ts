import { MongocampError } from '@sfxcode/mongocamp-server-core'
import { definePlugin } from 'nitro'

type Item = { qty: unknown, price: unknown }

/**
 * The sum of the items. A before-hook sees the documents of every collection as `Record<string, unknown>`, with driver values: whole
 * numbers arrive as `Long`, hence `Number(...)`. The schema validates after the hooks, so a wrong item is still refused.
 */
function totalOf(items: unknown): number {
  return Array.isArray(items) ? (items as Item[]).reduce((sum, item) => sum + Number(item.qty) * Number(item.price), 0) : 0
}

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('mongocamp:document:beforeInsert', ({ collectionName, documents }) => {
    if (collectionName !== 'orders') {
      return
    }
    for (const order of documents) {
      if (order.status === 'shipped') {
        // refuses the whole request, nothing is written
        throw MongocampError.badRequest('a new order cannot be shipped yet')
      }
      order.total = totalOf(order.items)
    }
  })

  nitroApp.hooks.hook('mongocamp:document:beforeUpdate', ({ collectionName, update }) => {
    // a partial update arrives as operators: recompute the total when the items change
    const set = update.$set as Record<string, unknown> | undefined
    if (collectionName === 'orders' && set?.items !== undefined) {
      set.total = totalOf(set.items)
    }
  })
})
