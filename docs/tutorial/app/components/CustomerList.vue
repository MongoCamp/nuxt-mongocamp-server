<script setup lang="ts">
import type { MongocampRequestError } from '@sfxcode/nuxt-mongocamp-server'

// #region list
// typed by server/mongocamp/customers.ts: name, email, _id as ObjectId, createdAt as Date
const customers = useMongocampCollection('customers')
const { data: list, refresh } = await useAsyncData('customers', () => customers.find({ sort: ['name'] }))
// #endregion list

// #region insert
const draft = reactive({ name: '', email: '' })
const issues = ref<Array<{ path: string, message: string }>>([])
const message = ref('')

async function add() {
  issues.value = []
  message.value = ''
  try {
    await customers.insert({ ...draft })
    draft.name = ''
    draft.email = ''
    await refresh()
  }
  catch (error) {
    // 400: the fields of the schema that do not fit; 409: a unique index (the email is taken)
    const failure = error as MongocampRequestError
    issues.value = failure.issues ?? []
    message.value = failure.message
  }
}
// #endregion insert
</script>

<template>
  <section id="customers">
    <h2>Customers</h2>
    <ul>
      <li
        v-for="customer in list ?? []"
        :key="documentId(customer)"
      >
        {{ customer.name }} &lt;{{ customer.email }}&gt;
      </li>
    </ul>
    <!-- #region form -->
    <form @submit.prevent="add">
      <input
        v-model="draft.name"
        placeholder="name"
      >
      <input
        v-model="draft.email"
        placeholder="email"
      >
      <button>Add</button>
      <p
        v-if="message"
        class="error"
      >
        {{ message }}
      </p>
      <ul class="issues">
        <li
          v-for="issue in issues"
          :key="issue.path"
        >
          {{ issue.path }}: {{ issue.message }}
        </li>
      </ul>
    </form>
    <!-- #endregion form -->
  </section>
</template>
