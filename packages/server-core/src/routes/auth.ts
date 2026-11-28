import type { H3, H3Event } from 'h3'
import { findUser } from '../auth/holder'
import { readLogin, readPasswordUpdate } from '../auth/requests'
import { readCredentials } from '../auth/service'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import { readJson } from '../http/body'

/**
 * `AuthRoutes.scala`. Login, logout and refresh exist with `AUTH_BEARER` only, changing the own password and api key with
 * `AUTH_HANDLER=mongo` only (a route that does not exist answers 404).
 */
export function registerAuthRoutes(app: H3, context: MongocampContext): void {
  const { auth } = context
  const bearerOf = (event: H3Event) => readCredentials(event.req).bearer

  if (auth.bearerEnabled) {
    app.post('/auth/login', async (event) => {
      const login = readLogin(await readJson(event))
      return jsonResponse(await auth.login(login.userId, login.password))
    })

    const logout = async (event: H3Event) => {
      await auth.authenticate(event.req)
      const token = bearerOf(event)
      if (token !== undefined) {
        await auth.tokens.invalidateToken(token)
      }
      return jsonResponse({ value: true })
    }
    app.post('/auth/logout', logout)
    app.delete('/auth/logout', logout)

    app.get('/auth/token/refresh', async (event) => {
      const user = await auth.authenticate(event.req)
      return jsonResponse(await auth.refresh(user.user, bearerOf(event)))
    })
  }

  const mongoHolder = auth.mongoHolder
  if (mongoHolder) {
    app.patch('/auth/profile/password', async (event) => {
      const user = await auth.authenticate(event.req)
      const password = readPasswordUpdate(await readJson(event))
      const result = await mongoHolder.updatePassword(user.userId, password)
      if (result.matched) {
        // the other tokens are revoked (the old password may have leaked), the token of this call stays valid
        await auth.tokens.invalidateUserTokens(user.userId, bearerOf(event))
      }
      return jsonResponse({ value: result.modified })
    })

    app.patch('/auth/profile/apikey', async (event) => {
      const user = await auth.authenticate(event.req)
      const { apiKey, user: updated } = await mongoHolder.updateApiKey(user.userId)
      auth.tokens.refreshUserTokens(updated)
      return jsonResponse({ value: apiKey })
    })
  }

  app.get('/auth/profile', async (event) => {
    const user = await auth.authenticate(event.req)
    return jsonResponse(await auth.profileOf(await findUser(auth.holder, user.userId)))
  })

  app.get('/auth/permissions', async (event) => {
    const user = await auth.authenticate(event.req)
    const collection = new URL(event.req.url).searchParams.get('collection')
    if (collection !== null) {
      return jsonResponse([user.permissionsFor(collection)])
    }
    const names = (await context.database.db().listCollections({}, { nameOnly: true }).toArray()).map(entry => entry.name).sort()
    return jsonResponse(user.permissionsForAll(names))
  })

  app.get('/auth/authenticated', async (event) => {
    await auth.authenticate(event.req)
    return jsonResponse({ value: true })
  })
}
