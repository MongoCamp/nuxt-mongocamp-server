// #region setup
export default defineNuxtConfig({
  modules: ['@sfxcode/nuxt-mongocamp-server'],
  compatibilityDate: '2026-11-01',
  mongocamp: {
    server: {
      enabled: true,
      config: {
        CONNECTION_DATABASE: 'shop',
        // the users of the tutorial; a real application keeps its users in MongoDB (the default `AUTH_HANDLER: 'mongo'`)
        AUTH_HANDLER: 'static',
        AUTH_USERS: JSON.stringify([
          { userId: 'ann', password: 'ann-secret', roles: ['shop'] },
          { userId: 'bob', password: 'bob-secret', roles: ['shop'] },
        ]),
        AUTH_ROLES: JSON.stringify([
          { name: 'shop', isAdmin: false, collectionGrants: [
            { name: '*', read: true, write: true, administrate: false, grantType: 'COLLECTION' },
            // step 11: the bucket of the avatars
            { name: 'avatars', read: true, write: true, administrate: false, grantType: 'BUCKET' },
          ] },
        ]),
      },
    },
  },
})
// #endregion setup
