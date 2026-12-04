<script setup lang="ts">
// browser suite (3.0.0, plan 12 phase 28): registration with the composable
const auth = useMongocampAuth()
const email = ref('')
const password = ref('')
const done = ref(false)
async function submit() {
  await auth.register({ email: email.value, password: password.value })
  done.value = true
}
</script>

<template>
  <form @submit.prevent="submit">
    <input
      id="email"
      v-model="email"
    >
    <input
      id="new-password"
      v-model="password"
      type="password"
    >
    <button
      id="register"
      type="submit"
    >
      register
    </button>
    <p id="registered">
      {{ done ? 'check your mail' : '' }}
    </p>
  </form>
</template>
