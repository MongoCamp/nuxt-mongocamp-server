<script setup lang="ts">
// #region login
const { login, logout, isLoggedIn } = useMongocampAuth()
const user = useMongocampUser()
const form = reactive({ user: 'ann', password: '' })
const failed = ref(false)

async function signIn() {
  failed.value = false
  try {
    await login(form.user, form.password)
  }
  catch {
    failed.value = true
  }
}
// #endregion login
</script>

<template>
  <section id="login">
    <template v-if="isLoggedIn">
      <span id="user">{{ user.user }}</span>
      <button @click="logout">
        Logout
      </button>
    </template>
    <form
      v-else
      @submit.prevent="signIn"
    >
      <input
        v-model="form.user"
        autocomplete="username"
      >
      <input
        v-model="form.password"
        type="password"
        autocomplete="current-password"
      >
      <button>Login</button>
      <span v-if="failed">wrong user or password</span>
    </form>
  </section>
</template>
