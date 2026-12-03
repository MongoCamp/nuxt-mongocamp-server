import evlog from 'evlog/nitro/v3'
import { defineConfig } from 'nitro/config'

export default defineConfig({
  serverDir: false,
  serverEntry: './server.ts',
  // Nitro plugins on the hooks of the core (`mongocamp:ready`, `mongocamp:<event>`)
  plugins: ['./plugins/features.ts', './plugins/collections.ts', './plugins/tracing.ts'],
  // one structured wide event per request (JSON in production, pretty in dev); the core adds its fields under `mongocamp`
  modules: [
    evlog({ env: { service: 'mongocamp-nitro-server' } }),
  ],
})
