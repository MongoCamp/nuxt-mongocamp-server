<script setup lang="ts">
// browser suite: the notes are read during SSR; after hydration the payload must be revived to BSON values (ObjectId) and dates
const notes = useMongocampCollection('notes')
const { data } = await useAsyncData('revival-notes', () => notes.find({ sort: ['text'] }))
const types = ref('pending')
onMounted(() => {
  const first = data.value?.[0] as Record<string, unknown> | undefined
  const id = first?._id as { _bsontype?: string } | undefined
  types.value = first === undefined ? 'none' : `${id?._bsontype ?? typeof id}/${first.createdAt instanceof Date ? 'Date' : typeof first.createdAt}`
})
</script>

<template>
  <div>
    <p id="count">
      {{ data?.length ?? 0 }}
    </p>
    <p id="types">
      {{ types }}
    </p>
  </div>
</template>
