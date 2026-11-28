import { defineHandler } from 'nitro'

export default defineHandler((event) => {
  const { adminApi } = useMongocampApi(event)
  return adminApi.listUsers()
})
