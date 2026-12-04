import type { H3, H3Event } from 'h3'
import { findUser } from '../auth/holder'
import { readLogin, readPasswordUpdate } from '../auth/requests'
import type { SessionLoginResult } from '../auth/service'
import { readCredentials } from '../auth/service'
import { refreshCookie, refreshTokenOf, sessionInfo } from '../auth/sessions'
import { MongocampError } from '../http/errors'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import { pathParam, queryParams, readJson, readOptionalJson } from '../http/input'

/**
 * `AuthRoutes.scala`. Login, logout and refresh exist with `AUTH_BEARER` only, changing the own password and api key with
 * `AUTH_HANDLER=mongo` only (a route that does not exist answers 404).
 */
export function registerAuthRoutes(app: H3, context: MongocampContext): void {
  const { auth, events } = context
  const bearerOf = (event: H3Event) => readCredentials(event.req).bearer

  if (auth.bearerEnabled) {
    app.post('/auth/login', async (event) => {
      const login = readLogin(await readJson(event))
      const result = await auth.login(login.userId, login.password, auth.limiter?.address(event.req), { userAgent: event.req.headers.get('user-agent') ?? undefined })
      if (events.has('user:login')) {
        const user = await auth.holder.findUserOption(login.userId)
        if (user) {
          events.publish('user:login', { user })
        }
      }
      return sessionResponse(event, result)
    })

    const logout = async (event: H3Event) => {
      const user = await auth.authenticate(event.req)
      const token = bearerOf(event)
      if (token !== undefined) {
        // 3.0.0: the session of the token ends with it
        const sessionId = auth.sessions.enabled ? await auth.tokens.sessionOf(token) : undefined
        if (sessionId !== undefined) {
          await auth.sessions.revoke(user.userId, sessionId)
          await auth.tokens.invalidateSessionTokens([sessionId])
        }
        await auth.tokens.invalidateToken(token)
      }
      events.publish('user:logout', { user: user.user })
      return auth.sessions.enabled
        ? jsonResponse({ value: true }, { headers: { 'set-cookie': refreshCookie(event.req, '', 0) } })
        : jsonResponse({ value: true })
    }
    app.post('/auth/logout', logout)
    app.delete('/auth/logout', logout)

    app.get('/auth/token/refresh', async (event) => {
      const user = await auth.authenticate(event.req)
      return jsonResponse(await auth.refresh(user.user, bearerOf(event)))
    })

    // 3.0.0 (plan 12 phase 23): sessions with rotating refresh tokens, only with AUTH_SESSIONS
    if (auth.sessions.enabled) {
      app.post('/auth/refresh-token', async (event) => {
        const body = await readOptionalJson(event)
        const refreshToken = refreshTokenOf(event.req, body)
        if (refreshToken === undefined) {
          throw MongocampError.unauthorized('no refresh token (body refreshToken or the cookie)')
        }
        return sessionResponse(event, await auth.refreshSession(refreshToken))
      })

      app.get('/auth/sessions', async (event) => {
        const user = await auth.authenticate(event.req)
        const token = bearerOf(event)
        const current = token !== undefined ? await auth.tokens.sessionOf(token) : undefined
        return jsonResponse((await auth.sessions.active(user.userId)).map(session => sessionInfo(session, current)))
      })

      app.delete('/auth/sessions/:sessionId', async (event) => {
        const user = await auth.authenticate(event.req)
        const sessionId = pathParam(event, 'sessionId')
        if (!await auth.sessions.revoke(user.userId, sessionId)) {
          throw MongocampError.notFound('could not find the session')
        }
        await auth.tokens.invalidateSessionTokens([sessionId])
        return jsonResponse({ value: true })
      })

      app.delete('/auth/sessions', async (event) => {
        const user = await auth.authenticate(event.req)
        await auth.revokeSessions(user.userId)
        return jsonResponse({ value: true }, { headers: { 'set-cookie': refreshCookie(event.req, '', 0) } })
      })
    }
  }

  /** The login answer; with a session the refresh token is also set as httpOnly cookie. */
  const sessionResponse = (event: H3Event, result: SessionLoginResult): Response => {
    if (result.refreshToken === undefined) {
      return jsonResponse(result)
    }
    const maxAge = result.refreshExpirationDate !== undefined ? (new Date(result.refreshExpirationDate).getTime() - Date.now()) / 1000 : 0
    return jsonResponse(result, { headers: { 'set-cookie': refreshCookie(event.req, result.refreshToken, maxAge) } })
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
        // 3.0.0: the other sessions end too, the one of this call stays
        const token = bearerOf(event)
        await auth.revokeSessions(user.userId, token !== undefined ? await auth.tokens.sessionOf(token) : undefined)
        events.publish('user:updatePassword', { user: user.user, changedUserId: user.userId })
      }
      return jsonResponse({ value: result.modified })
    })

    app.patch('/auth/profile/apikey', async (event) => {
      const user = await auth.authenticate(event.req)
      const { apiKey, user: updated } = await mongoHolder.updateApiKey(user.userId)
      auth.tokens.refreshUserTokens(updated)
      events.publish('user:updateApiKey', { user: user.user, changedUserId: user.userId })
      return jsonResponse({ value: apiKey })
    })
  }

  app.get('/auth/profile', async (event) => {
    const user = await auth.authenticate(event.req)
    return jsonResponse(await auth.profileOf(await findUser(auth.holder, user.userId)))
  })

  app.get('/auth/permissions', async (event) => {
    const user = await auth.authenticate(event.req)
    const collection = queryParams(event).get('collection')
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
