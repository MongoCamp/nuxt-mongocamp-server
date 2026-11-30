import { toErrorResponse } from '@sfxcode/mongocamp-server-core'
import { defineHandler } from 'nitro'
import { readBody } from 'nitro/h3'

// a Nitro route with the server collection: the caller of the request (its bearer token) writes, with the behaviours of the declaration
export default defineHandler(async (event) => {
  try {
    const { text } = await readBody<{ text: string }>(event) ?? { text: '' }
    return await useMongocampServerCollection('notes', { user: event }).insert({ text })
  }
  catch (error) {
    return toErrorResponse(error)
  }
})
