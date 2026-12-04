<script setup lang='ts'>
import { consola } from 'consola'

const url = useMongocampUrl()

const { systemApi } = useMongocampApi()
const { findByField } = useMongocampSearch()
const collectionsApi = useMongocampApiCollections()

const { login, logout, isLoggedIn, userGrants } = useMongocampAuth()
const state = useMongocampStorage()
const user = useMongocampUser()

// the playground's .env user is created by server/plugins/mongocamp-admin.ts; its password is never sent to the browser
const credentials = reactive({ user: 'admin', password: '' })
const loginError = ref('')
const loginPending = ref(false)

const { data: version, error: versionError, refresh: reloadVersion } = await useLazyAsyncData('version', () => systemApi.version())

// 3.0: only with a session — before the login the read answered 401, which the server logged on every page load (SSR)
const { data: adminRole, refresh: reloadRole } = await useLazyAsyncData('adminRole', () => (isLoggedIn.value ? findByField('mc_roles', 'name', 'admin*') : Promise.resolve(null)), { watch: [isLoggedIn] })

// users and roles with the token of the logged in user (an administrator sees them, everyone else gets a 403)
const admin = useMongocampApiAdmin()
const roles = ref<unknown>(null)
const users = ref<unknown>(null)
async function reloadAdmin() {
  if (!isLoggedIn.value) {
    roles.value = users.value = null
    return
  }
  try {
    [roles.value, users.value] = await Promise.all([admin.listRoles(), admin.listUsers()])
  }
  catch (e) {
    roles.value = users.value = String(e)
  }
}

// client-side only: depends on the browser session token
const collections = ref<string[]>([])
const collectionsError = ref('')
const userCollections = computed(() => collections.value.filter(name => !name.startsWith('mc_')))
const mcCollections = computed(() => collections.value.filter(name => name.startsWith('mc_')))
const selected = ref('')
const browser = shallowRef<ReturnType<typeof usePaginatedFind> | null>(null)

// the documents come as relaxed Extended JSON ({"$oid"}, {"$date"}, ...): typed values for the table
const browserRows = computed(() => (browser.value?.documents.value ?? []).map(document => fromExtendedJson(document)))
const browserColumns = computed(() => [...new Set(browserRows.value.flatMap(row => Object.keys(row)))].filter(key => key !== '_id'))

function displayValue(value: unknown): string {
  if (value === undefined || value === null) {
    return ''
  }
  if (value instanceof Date) {
    return value.toISOString()
  }
  if (typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) {
    // ObjectId, Decimal128, Long, Binary, ...
    return String(value)
  }
  return typeof value === 'object' ? JSON.stringify(value, (_key, entry) => (typeof entry === 'bigint' ? entry.toString() : entry)) : String(value)
}

async function loadCollections() {
  collectionsError.value = ''
  try {
    collections.value = await collectionsApi.list()
  }
  catch (e) {
    collections.value = []
    collectionsError.value = String(e)
  }
}

async function selectCollection(name: string) {
  selected.value = name
  browser.value = usePaginatedFind(name, { rowsPerPage: 5 })
  await browser.value.load()
}

// a declared collection (server/mongocamp/playground_orders.ts): typed and decoded documents, the issues of an invalid insert
const orders = useMongocampCollection('playground_orders')
// 2.4: expand the customer of each order (read with the rights of the user on playground_customers)
const orderPages = orders.paginated({ rowsPerPage: 5, sort: ['-_id'], expand: ['customerId'] })
// the same collection live: other tabs and other clients change it (replica set: Server-Sent Events, else polling)
const liveOrders = useMongocampLive('playground_orders', { immediate: false })
const newOrder = reactive({ customer: '', qty: 1 })
const orderIssues = ref<Array<{ path: string, message: string }>>([])
const orderError = ref('')

async function addOrder() {
  orderIssues.value = []
  orderError.value = ''
  try {
    // 2.4: a Nitro route with useMongocampServerCollection creates the customer and the order (server/api/playground/orders.post.ts)
    await $fetch('/api/playground/orders', {
      method: 'POST',
      headers: { authorization: `Bearer ${useMongocampStorage().value.token}` },
      body: { customer: newOrder.customer, qty: newOrder.qty },
    })
    newOrder.customer = ''
    await orderPages.load()
  }
  catch (e) {
    // the route answers the error body of the API: msg and, for an invalid document, issues
    const body = (e as { data?: { msg?: string, issues?: Array<{ path: string, message: string }> } }).data
    orderIssues.value = body?.issues ?? []
    orderError.value = body?.msg ?? String(e)
  }
}

async function actionLogin() {
  loginError.value = ''
  loginPending.value = true
  try {
    await login(credentials.user, credentials.password)
  }
  catch (e) {
    loginError.value = String(e)
    consola.error(e)
  }
  finally {
    loginPending.value = false
  }
}

function actionLogout() {
  logout()
}

function actionReload() {
  reloadVersion()
  reloadAdmin()
  reloadRole()
  if (isLoggedIn.value) loadCollections()
}

watch(isLoggedIn, (loggedIn) => {
  reloadAdmin()
  if (loggedIn) {
    loadCollections()
    orderPages.load()
    liveOrders.start()
  }
  else {
    collections.value = []
    selected.value = ''
    browser.value = null
  }
})

onMounted(() => {
  reloadVersion()
  if (isLoggedIn.value) {
    reloadAdmin()
    loadCollections()
    orderPages.load()
    liveOrders.start()
  }
})
</script>

<template>
  <div class="p-6 max-w-5xl mx-auto font-sans">
    <h2 class="text-2xl font-bold">
      MongoCamp Playground
    </h2>
    <div class="text-gray-500">
      {{ url }}
    </div>

    <h3 class="mt-6 font-semibold">
      Server
    </h3>
    <div class="text-lg">
      <span
        v-if="versionError"
        class="text-red-500"
      >unreachable: {{ versionError.message }}</span>
      <pre v-else>{{ version }}</pre>
    </div>

    <h3 class="mt-6 font-semibold">
      Session
    </h3>
    <div class="text-lg">
      logged in:
      <span :class="isLoggedIn ? 'text-green-600' : 'text-red-500'">{{ isLoggedIn }}</span>
      <span v-if="isLoggedIn"> · user: {{ user.user }} ({{ user.isAdmin ? 'admin' : 'user' }})</span>
    </div>
    <div class="mt-2">
      <input
        v-model="credentials.user"
        placeholder="user"
        autocomplete="username"
        class="border px-2 py-1 mr-2"
      >
      <input
        v-model="credentials.password"
        type="password"
        placeholder="password"
        autocomplete="current-password"
        class="border px-2 py-1 mr-2"
        @keyup.enter="actionLogin"
      >
      <button
        class="btn-green"
        :disabled="loginPending"
        @click="actionLogin"
      >
        Login
      </button>
      <button
        class="ml-4 btn-red"
        @click="actionLogout"
      >
        Logout
      </button>
      <button
        class="ml-4 btn-blue"
        @click="actionReload"
      >
        Reload all
      </button>
    </div>
    <div
      v-if="loginError"
      class="mt-2 text-red-500"
    >
      {{ loginError }}
    </div>

    <h4 class="mt-4 font-semibold">
      Token
    </h4>
    <textarea
      v-model="state.token"
      rows="4"
      class="w-full"
    />

    <h4 class="mt-4 font-semibold">
      Grants (Client)
    </h4>
    <pre>{{ userGrants }}</pre>

    <h3 class="mt-6 font-semibold">
      Collections (Client API)
    </h3>
    <div
      v-if="!isLoggedIn"
      class="text-gray-500"
    >
      Log in to list collections.
    </div>
    <div v-else>
      <div
        v-if="collectionsError"
        class="text-red-500"
      >
        {{ collectionsError }}
      </div>
      <div class="flex flex-wrap gap-2">
        <button
          v-for="name in userCollections"
          :key="name"
          :class="name === selected ? 'btn-blue' : 'btn-green'"
          @click="selectCollection(name)"
        >
          {{ name }}
        </button>
        <span
          v-if="!userCollections.length && !collectionsError"
          class="text-gray-500"
        >
          no user collections
        </span>
      </div>
    </div>

    <h3 class="mt-6 font-semibold">
      MongoCamp Collections (mc_*)
    </h3>
    <div
      v-if="!isLoggedIn"
      class="text-gray-500"
    >
      Log in to list collections.
    </div>
    <div
      v-else
      class="flex flex-wrap gap-2"
    >
      <button
        v-for="name in mcCollections"
        :key="name"
        :class="name === selected ? 'btn-blue' : 'btn-green'"
        @click="selectCollection(name)"
      >
        {{ name }}
      </button>
    </div>

    <div
      v-if="browser"
      class="mt-4"
    >
      <h4 class="font-semibold">
        {{ selected }} — page {{ browser.page.value }}
      </h4>
      <div>
        <button
          class="btn-blue"
          :disabled="browser.page.value <= 1 || browser.pending.value"
          @click="browser.previousPage()"
        >
          Previous
        </button>
        <button
          class="ml-4 btn-blue"
          :disabled="browser.pending.value"
          @click="browser.nextPage()"
        >
          Next
        </button>
      </div>
      <div
        v-if="browser.error.value"
        class="text-red-500"
      >
        {{ browser.error.value }}
      </div>
      <div v-else-if="browser.pending.value">
        loading…
      </div>
      <table
        v-else
        class="text-sm"
      >
        <thead>
          <tr>
            <th class="pr-4 text-left">
              id
            </th>
            <th
              v-for="column in browserColumns"
              :key="column"
              class="pr-4 text-left"
            >
              {{ column }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in browserRows"
            :key="documentId(row)"
          >
            <td class="pr-4 font-mono">
              {{ documentId(row) }}
            </td>
            <td
              v-for="column in browserColumns"
              :key="column"
              class="pr-4"
            >
              {{ displayValue(row[column]) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <h3 class="mt-6 font-semibold">
      Declared collection playground_orders (typed)
    </h3>
    <div
      v-if="!isLoggedIn"
      class="text-gray-500"
    >
      Log in to see the orders.
    </div>
    <div v-else>
      <form
        class="flex gap-2 items-center"
        @submit.prevent="addOrder"
      >
        <input
          v-model="newOrder.customer"
          placeholder="customer"
          class="border px-2"
        >
        <input
          v-model.number="newOrder.qty"
          type="number"
          class="border px-2 w-20"
        >
        <button
          class="btn-green"
          type="submit"
        >
          Add order
        </button>
      </form>
      <div
        v-if="orderError"
        class="mt-2 text-red-500"
      >
        {{ orderError }}
        <ul>
          <li
            v-for="issue in orderIssues"
            :key="issue.path"
          >
            {{ issue.path }}: {{ issue.message }}
          </li>
        </ul>
      </div>
      <div class="mt-2 text-gray-500">
        {{ orderPages.countRows.value ?? 0 }} orders
      </div>
      <div class="mt-2 text-gray-500">
        live: {{ liveOrders.status.value }} · {{ liveOrders.documents.value.length }} orders
        <span
          v-for="order in liveOrders.documents.value"
          :key="documentId(order)"
          class="ml-2"
        >{{ order.customer }} ({{ order.qty }})</span>
      </div>
      <table class="text-sm">
        <tbody>
          <tr
            v-for="order in orderPages.documents.value"
            :key="documentId(order)"
          >
            <td class="pr-4">
              {{ order.customer }}
            </td>
            <td class="pr-4">
              {{ order.qty }}
            </td>
            <td class="pr-4">
              {{ order.status }}
            </td>
            <td class="pr-4 text-gray-500">
              {{ order.createdBy }}
            </td>
            <td class="pr-4 text-gray-500">
              {{ order.customerId?.name ?? '' }} {{ order.customerId?.createdAt?.toLocaleDateString() ?? '' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <h3 class="mt-6 font-semibold">
      Admin API (client, token of the user)
    </h3>
    <h4 class="font-semibold">
      Roles
    </h4>
    <pre>{{ roles }}</pre>
    <h4 class="font-semibold">
      Users
    </h4>
    <pre>{{ users }}</pre>
    <h4 class="font-semibold">
      Admin role (search)
    </h4>
    <pre>{{ adminRole }}</pre>
  </div>
</template>
