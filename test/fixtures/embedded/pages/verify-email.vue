<script setup lang="ts">
// browser suite (3.0.0, plan 12 phase 28): the link of the verification mail
const auth = useMongocampAuth()
const route = useRoute()
const result = ref('pending')
onMounted(async () => {
  try {
    await auth.verifyEmail(String(route.query.token ?? ''))
    result.value = 'verified'
  }
  catch (error) {
    result.value = `failed ${(error as { status?: number }).status}`
  }
})
</script>

<template>
  <p id="verified">
    {{ result }}
  </p>
</template>
