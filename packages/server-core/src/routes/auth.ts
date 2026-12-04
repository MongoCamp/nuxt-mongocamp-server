import type { H3, H3Event } from 'h3'
import { findUser } from '../auth/holder'
import { readLogin, readPasswordUpdate, readProfileUpdate } from '../auth/requests'
import type { SessionLoginResult } from '../auth/service'
import { readCredentials } from '../auth/service'
import { refreshCookie, refreshTokenOf, sessionInfo, wantsRefreshTokenInBody } from '../auth/sessions'
import { MongocampError } from '../http/errors'
import { asObject, optionalString, requiredString, stringList } from '../http/validate'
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
      return sessionResponse(event, result, wantsRefreshTokenInBody(event.req))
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
        // a token of the body is answered in the body, one of the cookie only as cookie
        return sessionResponse(event, await auth.refreshSession(refreshToken.token), refreshToken.fromBody || wantsRefreshTokenInBody(event.req))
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

  /**
   * The login answer; with a session the refresh token is set as httpOnly cookie, and it is in the body only when the client asked for it
   * there (3.0.0: a script on a page must not read it from an answer).
   */
  const sessionResponse = (event: H3Event, result: SessionLoginResult, inBody: boolean): Response => {
    const { refreshToken, ...rest } = result
    if (refreshToken === undefined) {
      return jsonResponse(rest)
    }
    const maxAge = result.refreshExpirationDate !== undefined ? (new Date(result.refreshExpirationDate).getTime() - Date.now()) / 1000 : 0
    return jsonResponse(inBody ? result : rest, { headers: { 'set-cookie': refreshCookie(event.req, refreshToken, maxAge) } })
  }

  // 3.0.0 (plan 12 phase 24): registration, verification and password reset; the routes exist only when they are switched on
  const flows = auth.flows
  if (flows !== undefined) {
    const accepted = () => jsonResponse({ value: true }, { status: 202 })
    if (flows.registration !== 'off') {
      app.post('/auth/register', async (event) => {
        const body = asObject(await readJson(event))
        await flows.register({
          email: requiredString(body, 'email'),
          password: requiredString(body, 'password'),
          userId: optionalString(body, 'userId'),
          displayName: optionalString(body, 'displayName'),
          inviteToken: optionalString(body, 'inviteToken'),
        }, event.req)
        // the same answer whether the address was new or not
        return accepted()
      })

      app.post('/auth/verify-email', async (event) => {
        await flows.verifyEmail(requiredString(asObject(await readJson(event)), 'token'))
        return jsonResponse({ value: true })
      })

      app.post('/auth/request-verification', async (event) => {
        await flows.requestVerification(requiredString(asObject(await readJson(event)), 'email'), event.req)
        return accepted()
      })

      app.post('/auth/invite', async (event) => {
        await auth.requireAdmin(event.req)
        const body = asObject(await readJson(event))
        await flows.invite(requiredString(body, 'email'), body.roles === undefined ? [] : stringList(body.roles, 'roles'), event.req)
        return jsonResponse({ value: true })
      })
    }
    // 3.0.0 (plan 12 phase 25): passwordless login by magic link or code (AUTH_PASSWORDLESS)
    if (flows.passwordless) {
      app.post('/auth/passwordless/request', async (event) => {
        await flows.requestMagicLink(requiredString(asObject(await readJson(event)), 'email'), event.req)
        return accepted()
      })

      app.post('/auth/passwordless/login', async (event) => {
        const body = asObject(await readJson(event))
        const input = { token: optionalString(body, 'token'), email: optionalString(body, 'email'), code: optionalString(body, 'code') }
        const address = auth.limiter?.address(event.req)
        // codes count as failed logins of the address (RATE_LIMIT_LOGIN): 6 digits must not be guessed over many requests
        const user = input.token === undefined && input.email !== undefined && auth.limiter !== undefined
          ? await auth.limiter.guardLogin(input.email.trim().toLowerCase(), address, () => flows.magicLogin(input))
          : await flows.magicLogin(input)
        return sessionResponse(event, await auth.startLogin(user, { userAgent: event.req.headers.get('user-agent') ?? undefined, ip: address }), wantsRefreshTokenInBody(event.req))
      })
    }
    if (flows.passwordReset) {
      app.post('/auth/request-password-reset', async (event) => {
        await flows.requestPasswordReset(requiredString(asObject(await readJson(event)), 'email'), event.req)
        return accepted()
      })

      app.post('/auth/reset-password', async (event) => {
        const body = asObject(await readJson(event))
        await flows.resetPassword(requiredString(body, 'token'), requiredString(body, 'password'))
        return jsonResponse({ value: true })
      })
    }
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

    // 3.1.0: the user changes its own displayName (the other fields stay with PATCH /admin/users/{userId})
    app.patch('/auth/profile', async (event) => {
      const user = await auth.authenticate(event.req)
      const update = readProfileUpdate(await readJson(event))
      const updated = await mongoHolder.updateProfile(user.userId, update)
      auth.tokens.refreshUserTokens(updated)
      events.publish('user:update', { user: user.user, changedUserId: user.userId, fields: [...Object.keys(update.set), ...update.unset] })
      return jsonResponse(await auth.profileOf(updated))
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
