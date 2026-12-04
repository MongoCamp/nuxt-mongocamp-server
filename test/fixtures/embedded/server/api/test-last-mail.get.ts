import { defineHandler } from 'nitro'

// 3.0.0: the last mail of the auth flows, for the browser suite only (test/browser/auth-flows.browser.test.ts)
export default defineHandler(() => (globalThis as { __lastMongocampMail?: unknown }).__lastMongocampMail ?? null)
