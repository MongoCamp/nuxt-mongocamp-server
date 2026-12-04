<script setup lang="ts">
// browser suite: a live list; another page adds a note and this list shows it (change streams or polling without a replica set)
const notes = useMongocampCollection('notes')
const { documents, status } = useMongocampLive('notes', { pollInterval: 500 })
const text = ref('')
async function add() {
  await notes.insert({ text: text.value })
  text.value = ''
}
</script>

<template>
  <div>
    <p id="status">
      {{ status }}
    </p>
    <ul id="live">
      <li
        v-for="note in documents"
        :key="String(note._id)"
      >
        {{ note.text }}
      </li>
    </ul>
    <input
      id="text"
      v-model="text"
    >
    <button
      id="add"
      @click="add"
    >
      add
    </button>
  </div>
</template>
