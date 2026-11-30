<script setup lang="ts">
import type { MongocampRequestError } from '@sfxcode/nuxt-mongocamp-server'

// #region live
// the orders of the user (owner), with the customer of each order (expand), updated when they change
const orders = useMongocampCollection('orders')
const live = useMongocampLive('orders', { expand: ['customerId'] })
// #endregion live

/** An order of the list: `customerId` is the customer document (or `null`) */
type Order = (typeof live.documents.value)[number]

const notice = ref('')

// #region versioned
async function markPaid(order: Order) {
  notice.value = ''
  try {
    // the version of the order that was read goes along: someone else's change in between answers 409
    await orders.update(order, { status: 'paid' })
  }
  catch (error) {
    const failure = error as MongocampRequestError
    notice.value = failure.isConflict ? `changed in the meantime, now: ${failure.current?.status}` : failure.message
  }
}
// #endregion versioned

// #region softdelete
const deleted = ref<Order[]>([])
async function remove(order: Order) {
  await orders.remove(order) // sets deletedAt, the order leaves every list
  deleted.value.push(order)
}
async function restore(order: Order) {
  await orders.restore(order)
  deleted.value = deleted.value.filter(entry => entry !== order)
}
// #endregion softdelete

// #region history
const history = ref<Array<{ operation: string, user: string, at: Date }>>([])
async function showHistory(order: Order) {
  history.value = await orders.history(order)
}
// #endregion history
</script>

<template>
  <section id="orders">
    <h2>Orders <small>({{ live.status.value }})</small></h2>
    <p
      v-if="notice"
      class="notice"
    >
      {{ notice }}
    </p>
    <!-- #region table -->
    <table>
      <tr
        v-for="order in live.documents.value"
        :key="documentId(order)"
      >
        <td>{{ order.customerId?.name ?? 'unknown customer' }}</td>
        <td>{{ order.items.length }} items</td>
        <td>{{ order.total }}</td>
        <td>{{ order.status }}</td>
        <td>{{ order.createdAt.toLocaleString() }}</td>
        <td>
          <button @click="markPaid(order)">
            Paid
          </button>
          <button @click="remove(order)">
            Delete
          </button>
          <button @click="showHistory(order)">
            History
          </button>
        </td>
      </tr>
    </table>
    <!-- #endregion table -->
    <p
      v-for="order in deleted"
      :key="documentId(order)"
    >
      deleted: {{ order.customerId?.name }}
      <button @click="restore(order)">
        Restore
      </button>
    </p>
    <ol>
      <li
        v-for="entry in history"
        :key="entry.at.toISOString()"
      >
        {{ entry.operation }} by {{ entry.user }} at {{ entry.at.toLocaleString() }}
      </li>
    </ol>
  </section>
</template>
