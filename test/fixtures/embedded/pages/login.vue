<script setup lang="ts">
// browser suite (3.0.0, plan 12 phase 2): login in the browser, the token refresh timer runs while logged in
const auth = useMongocampAuth()
const user = useMongocampUser()
const userId = ref('alice')
const password = ref('alice-password')
async function submit() {
  await auth.login(userId.value, password.value)
}
</script>

<template>
  <form @submit.prevent="submit">
    <input
      id="user-id"
      v-model="userId"
    >
    <input
      id="password"
      v-model="password"
      type="password"
    >
    <button
      id="login"
      type="submit"
    >
      login
    </button>
    <p id="logged-in">
      {{ auth.isLoggedIn.value ? user.user : 'no' }}
    </p>
  </form>
</template>
