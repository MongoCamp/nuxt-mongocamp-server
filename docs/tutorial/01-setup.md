# 1. Setup

Install the module, `nitro` (the module runs on Nitro 3), a schema library and `mongodb` (for `ObjectId` in schemas):

```bash
pnpm add @sfxcode/nuxt-mongocamp-server nitro zod mongodb
```

Switch the embedded server on. The API then runs inside your app under `/api/mongocamp-server`, and every composable uses it:

<<< @/tutorial/app/nuxt.config.ts#setup

The two users `ann` and `bob` come from the configuration (`AUTH_HANDLER: 'static'`), so the tutorial needs no user management. A real app keeps its users in MongoDB, which is the default: on the first start the server creates `admin` with a random password and prints it to the log. See [Authentication](/guide/authentication).

The connection uses the `CONNECTION_*` variables (default `localhost:27017`) or `NUXT_MONGOCAMP_SERVER_CONNECTION_URI`. Environment variables win over the `config` of `nuxt.config.ts`.

## Log in

`useMongocampAuth` logs in and keeps the session in a cookie. The cookie goes along with server side rendering too, so pages render with the user's data:

<<< @/tutorial/app/components/ShopLogin.vue#login

The app shows the lists only to a logged-in user:

<<< @/tutorial/app/app.vue

Run `pnpm dev` and log in as `ann` with `ann-secret`.
