import { defineHandler } from 'nitro'
import { useRuntimeConfig } from 'nitro/runtime-config'

export default defineHandler(() => {
  return useRuntimeConfig().mongocampApiKey // Returns `dev_key`
})
