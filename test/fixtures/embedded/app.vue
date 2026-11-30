<script setup lang="ts">
// rendered on the server with the session cookie of the request: each user sees only the own notes (owner)
const notes = useMongocampCollection('notes')
const { data } = await useAsyncData('notes', () => notes.find({ sort: ['text'] }))
const user = useMongocampUser()
</script>

<template>
  <div>
    <p id="user">
      {{ user.user || 'anonymous' }}
    </p>
    <ul id="notes">
      <li
        v-for="note in data ?? []"
        :key="String(note._id)"
      >
        {{ note.text }} ({{ note.owner }})
      </li>
    </ul>
  </div>
</template>
