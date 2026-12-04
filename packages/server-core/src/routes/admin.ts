import type { H3 } from 'h3'
import { AuthErrors, findRole, findUser } from '../auth/holder'
import { readPasswordUpdate, readRole, readRoleNames, readUpdateRole, readUserInformation, readUserUpdate } from '../auth/requests'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import { MongocampError } from '../http/errors'
import { paginationHeaders, readPaging } from '../http/paging'
import { pathParam, queryParams, readJson } from '../http/input'

/**
 * `AdminRoutes.scala`: users and roles, for admins only. Listing and reading work with every auth handler, the changes only with
 * `AUTH_HANDLER=mongo`.
 */
export function registerAdminRoutes(app: H3, context: MongocampContext): void {
  const { auth, events } = context

  app.get('/admin/users', async (event) => {
    await auth.requireAdmin(event.req)
    const params = queryParams(event)
    const { items, info } = await auth.holder.allUsers(params.get('filter') ?? undefined, readPaging(params))
    const profiles = await Promise.all(items.map(user => auth.profileOf(user)))
    return jsonResponse(profiles, { headers: paginationHeaders(info) })
  })

  app.get('/admin/users/:userId', async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse(await auth.profileOf(await findUser(auth.holder, pathParam(event, 'userId'))))
  })

  app.get('/admin/roles', async (event) => {
    await auth.requireAdmin(event.req)
    const params = queryParams(event)
    const { items, info } = await auth.holder.allRoles(params.get('filter') ?? undefined, readPaging(params))
    return jsonResponse(items, { headers: paginationHeaders(info) })
  })

  app.get('/admin/roles/:roleName', async (event) => {
    await auth.requireAdmin(event.req)
    const role = await findRole(auth.holder, pathParam(event, 'roleName'))
    if (!role) {
      throw MongocampError.notFound('Could not find UserRole')
    }
    return jsonResponse(role)
  })

  const holder = auth.mongoHolder
  if (!holder) {
    return
  }

  app.put('/admin/users', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const user = readUserInformation(await readJson(event))
    if (user.userId.trim() === '') {
      throw new MongocampError('UserId could not be empty', 412)
    }
    const created = await holder.addUser(user)
    events.publish('user:create', { user: admin.user, createdUser: created })
    return jsonResponse(await auth.profileOf(created))
  })

  // 3.0.0 (plan 12 phase 22): the optional profile fields (email, emailVerified, displayName, disabled)
  app.patch('/admin/users/:userId', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const userId = pathParam(event, 'userId')
    const update = readUserUpdate(await readJson(event))
    const user = await holder.updateProfile(userId, update)
    if (update.set.disabled === true) {
      // a disabled user has no valid token any more
      await auth.tokens.invalidateUserTokens(userId)
      await auth.revokeSessions(userId)
    }
    else {
      auth.tokens.refreshUserTokens(user)
    }
    events.publish('user:update', { user: admin.user, changedUserId: userId, fields: [...Object.keys(update.set), ...update.unset] })
    return jsonResponse(await auth.profileOf(user))
  })

  app.patch('/admin/users/:userId/apikey', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const { apiKey, user } = await holder.updateApiKey(pathParam(event, 'userId'))
    auth.tokens.refreshUserTokens(user)
    events.publish('user:updateApiKey', { user: admin.user, changedUserId: user.userId })
    return jsonResponse({ value: apiKey })
  })

  app.patch('/admin/users/:userId/password', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const userId = pathParam(event, 'userId')
    const password = readPasswordUpdate(await readJson(event))
    const result = await holder.updatePassword(userId, password)
    if (result.matched) {
      // all tokens of the user are revoked
      await auth.tokens.invalidateUserTokens(userId)
      await auth.revokeSessions(userId)
      events.publish('user:updatePassword', { user: admin.user, changedUserId: userId })
    }
    return jsonResponse({ value: result.modified })
  })

  app.patch('/admin/users/:userId/roles', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const roles = readRoleNames(await readJson(event))
    const user = await holder.updateUserRoles(pathParam(event, 'userId'), roles)
    // the tokens of the user use the new roles right away
    auth.tokens.refreshUserTokens(user)
    events.publish('user:updateRoles', { user: admin.user, changedUserId: user.userId, userRoles: roles })
    return jsonResponse(await auth.profileOf(user))
  })

  app.delete('/admin/users/:userId', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const userId = pathParam(event, 'userId')
    const deleted = await holder.deleteUser(userId)
    if (!deleted) {
      // 2.0.0; 1.x answered false
      throw AuthErrors.userNotFound(userId)
    }
    await auth.tokens.invalidateUserTokens(userId)
    await auth.revokeSessions(userId)
    events.publish('user:delete', { user: admin.user, deletedUser: userId })
    return jsonResponse({ value: deleted })
  })

  app.put('/admin/roles', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const role = readRole(await readJson(event))
    if (role.name.trim() === '') {
      throw new MongocampError('Role name could not be empty', 412)
    }
    const created = await holder.addRole(role)
    events.publish('role:create', { user: admin.user, role: created })
    return jsonResponse(created)
  })

  app.patch('/admin/roles/:roleName', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const update = readUpdateRole(await readJson(event))
    const roleName = pathParam(event, 'roleName')
    const updated = await holder.updateRole(roleName, update)
    events.publish('role:update', { user: admin.user, role: roleName, updateRoleRequest: update })
    return jsonResponse(updated)
  })

  app.delete('/admin/roles/:roleName', async (event) => {
    const admin = await auth.requireAdmin(event.req)
    const roleName = pathParam(event, 'roleName')
    const deleted = await holder.deleteRole(roleName)
    if (!deleted) {
      // 2.0.0; 1.x answered false
      throw MongocampError.notFound('Could not find UserRole')
    }
    events.publish('role:delete', { user: admin.user, deletedRole: roleName })
    return jsonResponse({ value: deleted })
  })
}
