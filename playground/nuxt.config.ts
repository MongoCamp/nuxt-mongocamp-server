import NuxtMongocamp from '..'

export default defineNuxtConfig({

  modules: [
    NuxtMongocamp,
    '@unocss/nuxt',
    // one wide event per request; the embedded MongoCamp API adds its fields under `mongocamp`
    'evlog/nuxt',
  ],
  ssr: true,

  runtimeConfig: {
    // private (server only): the administrator that server/plugins/mongocamp-admin.ts creates; never put credentials into `public`
    playgroundAdmin: {
      user: process.env.MONGOCAMP_ADMIN_USER ?? 'admin',
      password: process.env.MONGOCAMP_ADMIN_PASSWORD ?? '',
    },
  },

  compatibilityDate: '2024-10-11',

  mongocamp: {
    // embedded server by default; MONGOCAMP_EXTERNAL=true uses the server at MONGOCAMP_URL
    url: process.env.MONGOCAMP_EXTERNAL === 'true' ? process.env.MONGOCAMP_URL : '',
    server: {
      enabled: process.env.MONGOCAMP_EXTERNAL !== 'true',
      config: { CONNECTION_DATABASE: 'mongocamp-playground' },
      metrics: true,
    },
    apiKey: process.env.NITRO_MONGOCAMP_API_KEY,
    refreshToken: true,
    tokenRefreshInterval: 10000,
  },

  unocss: {
    attributify: true,
    preflight: false,
    icons: {
      scale: 1.2,
    },
    shortcuts: [
      // you could still have object style
      {
        btn: 'py-2 px-4 font-semibold rounded-lg shadow-md',
      },
      // dynamic shortcuts
      [/^btn-(.*)$/, ([, c]) => `bg-${c}-400 text-${c}-100 py-2 px-4 rounded-lg`],
    ],
  },
})
