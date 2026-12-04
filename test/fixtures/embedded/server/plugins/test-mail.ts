import { definePlugin } from 'nitro'

// 3.0.0: the browser suite of the auth flows reads the last mail of the server (a fixture of the tests, never part of an app)
export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('mongocamp:auth:mail', (mail: { kind: string, to: string, token: string }) => {
    (globalThis as { __lastMongocampMail?: unknown }).__lastMongocampMail = { kind: mail.kind, to: mail.to, token: mail.token }
  })
})
