import { definePlugin } from 'nitro'
import { closeMongocampCore } from './core'

/** Closes the embedded server with Nitro. */
export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('close', async () => {
    await closeMongocampCore()
  })
})
