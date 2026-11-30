<script setup lang="ts">
const { isLoggedIn } = useMongocampAuth()
</script>

<template>
  <main>
    <h1>Shop</h1>
    <ShopLogin />
    <!-- the lists need a session: rendered on the server when the request has one, else after the login -->
    <template v-if="isLoggedIn">
      <CustomerList />
      <OrderList />
    </template>
  </main>
</template>
