import type { H3, H3Event } from 'h3'
import { getRouterParam } from 'h3'
import { findRole, findUser } from '../auth/holder'
import { readPasswordUpdate, readRole, readRoleNames, readUpdateRole, readUserInformation } from '../auth/requests'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import { readJson } from '../http/body'
import { MongocampError } from '../http/errors'
import { paginationHeaders, readPaging } from '../http/paging'

function pathParam(event: H3Event, name: string): string {
  return getRouterParam(event, name, { decode: true }) ?? ''
}

/**
 * `AdminRoutes.scala`: users and roles, for admins only. Listing and reading work with every auth handler, the changes only with
 * `AUTH_HANDLER=mongo`.
 */
export function registerAdminRoutes(app: H3, context: MongocampContext): void {
  const { auth } = context

  app.get('/admin/users', async (event) => {
    await auth.requireAdmin(event.req)
    const params = new URL(event.req.url).searchParams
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
    const params = new URL(event.req.url).searchParams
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
    await auth.requireAdmin(event.req)
    const user = readUserInformation(await readJson(event))
    if (user.userId.trim() === '') {
      throw new MongocampError('UserId could not be empty', 412)
    }
    return jsonResponse(await auth.profileOf(await holder.addUser(user)))
  })

  app.patch('/admin/users/:userId/apikey', async (event) => {
    await auth.requireAdmin(event.req)
    const { apiKey, user } = await holder.updateApiKey(pathParam(event, 'userId'))
    auth.tokens.refreshUserTokens(user)
    return jsonResponse({ value: apiKey })
  })

  app.patch('/admin/users/:userId/password', async (event) => {
    await auth.requireAdmin(event.req)
    const userId = pathParam(event, 'userId')
    const password = readPasswordUpdate(await readJson(event))
    const result = await holder.updatePassword(userId, password)
    if (result.matched) {
      // all tokens of the user are revoked
      await auth.tokens.invalidateUserTokens(userId)
    }
    return jsonResponse({ value: result.modified })
  })

  app.patch('/admin/users/:userId/roles', async (event) => {
    await auth.requireAdmin(event.req)
    const roles = readRoleNames(await readJson(event))
    const user = await holder.updateUserRoles(pathParam(event, 'userId'), roles)
    // the tokens of the user use the new roles right away
    auth.tokens.refreshUserTokens(user)
    return jsonResponse(await auth.profileOf(user))
  })

  app.delete('/admin/users/:userId', async (event) => {
    await auth.requireAdmin(event.req)
    const userId = pathParam(event, 'userId')
    const deleted = await holder.deleteUser(userId)
    if (deleted) {
      await auth.tokens.invalidateUserTokens(userId)
    }
    return jsonResponse({ value: deleted })
  })

  app.put('/admin/roles', async (event) => {
    await auth.requireAdmin(event.req)
    const role = readRole(await readJson(event))
    if (role.name.trim() === '') {
      throw new MongocampError('Role name could not be empty', 412)
    }
    return jsonResponse(await holder.addRole(role))
  })

  app.patch('/admin/roles/:roleName', async (event) => {
    await auth.requireAdmin(event.req)
    const update = readUpdateRole(await readJson(event))
    return jsonResponse(await holder.updateRole(pathParam(event, 'roleName'), update))
  })

  app.delete('/admin/roles/:roleName', async (event) => {
    await auth.requireAdmin(event.req)
    return jsonResponse({ value: await holder.deleteRole(pathParam(event, 'roleName')) })
  })
}
