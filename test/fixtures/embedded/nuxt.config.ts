import MyModule from '../../../src/module'

// The e2e fixture of the embedded server (plan 06, phase 14): two users of the static auth handler, a declared collection with owner and
// timestamps, a page that renders it on the server and a Nitro route with the server collection. The database comes from the test.
const users = [
  { userId: 'alice', password: 'alice-password', roles: ['writer'] },
  { userId: 'bob', password: 'bob-password', roles: ['writer'] },
]
const roles = [{ name: 'writer', isAdmin: false, collectionGrants: [{ name: '*', read: true, write: true, administrate: false, grantType: 'COLLECTION' }] }]

export default defineNuxtConfig({
  modules: [MyModule],
  mongocamp: {
    // the browser suite (3.0.0) watches the refresh timer (it shortens the interval at runtime: NUXT_PUBLIC_MONGOCAMP_TOKEN_REFRESH_INTERVAL)
    refreshToken: true,
    server: {
      enabled: true,
      jobs: false,
      connectionUri: process.env.MONGO_URL ?? 'mongodb://localhost:27017',
      config: {
        CONNECTION_DATABASE: process.env.E2E_DATABASE ?? 'mongocamp_e2e',
        // 3.0.0: the browser suite of the auth flows (test/browser/auth-flows.browser.test.ts) needs users of the database
        ...(process.env.E2E_AUTH_FLOWS === 'true'
          ? { AUTH_HANDLER: 'mongo', AUTH_REGISTRATION: 'open', AUTH_REQUIRE_VERIFIED_EMAIL: true, AUTH_REGISTRATION_ROLES: ['writer'] }
          : { AUTH_HANDLER: 'static', AUTH_USERS: JSON.stringify(users), AUTH_ROLES: JSON.stringify(roles) }),
        // 3.0.0: the browser suite of the sessions switches them on (test/browser/sessions.browser.test.ts)
        AUTH_SESSIONS: process.env.E2E_AUTH_SESSIONS === 'true',
      },
    },
  },
})
