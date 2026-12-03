import type { UserInformation } from '../auth/model'
import type { MongocampContext } from '../context'
import type { WriteInterceptorPayloads } from '../events/interceptors'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import type { ResolvedBehaviours } from './behaviours'
import type { MongocampCollectionDefinition } from './declarations'
import { getPath, setPath } from './protect'

/**
 * The behaviour `tenant` (2.10.0): multi-tenancy in one flag, built like `owner` (which stays as it is and combines with it).
 *
 *   tenant: { field: 'orgId', of: ({ user }) => organisationOf(user.userId) }
 *
 * An insert gets the tenant of the user (a sent value is ignored: the field is a system field); every read, expand, live update, export,
 * aggregation and the target of every write sees the documents of the caller's tenant only. A user without tenant (`of` answers null) gets
 * 403 on the collection. Administrators see and write every tenant (`adminBypass`, default true); an administrator's insert gets the
 * administrator's tenant, or none when it has none — act for a user (`X-AUTH-ACT-AS`) to insert for a tenant.
 */

type Tenant = NonNullable<ResolvedBehaviours['tenant']>

function noTenant(collection: string): MongocampError {
  return MongocampError.forbidden(`the user belongs to no tenant of the collection ${collection}`, ErrorCodes.accessDenied)
}

/** Registers the behaviour for the given declarations. The returned function removes it. */
export function registerTenant(context: MongocampContext, own: Set<MongocampCollectionDefinition>): () => void {
  const tenantFor = (collection: string): Tenant | undefined => {
    const declared = context.collections.resolve(context, collection)
    return declared !== undefined && own.has(declared.definition) ? declared.behaviours.tenant : undefined
  }
  const tenantOf = (tenant: Tenant, user: UserInformation, collectionName: string) => Promise.resolve(tenant.of({ user, collectionName }))
  const bypasses = (tenant: Tenant, event: { isAdmin?: boolean }) => tenant.adminBypass && event.isAdmin === true

  const removers = [
    context.interceptors.on('document:beforeInsert', async (event: WriteInterceptorPayloads['document:beforeInsert']) => {
      const tenant = tenantFor(event.collectionName)
      if (tenant === undefined) {
        return
      }
      const value = await tenantOf(tenant, event.user, event.collectionName)
      if (value === null) {
        if (bypasses(tenant, event)) {
          return
        }
        throw noTenant(event.collectionName)
      }
      for (const document of event.documents) {
        setPath(document, tenant.field, value)
      }
    }, { stage: 'system' }),

    // a replaced document stored before the behaviour (without tenant) gets the caller's, like a new one
    context.interceptors.on('document:beforeReplace', async (event: WriteInterceptorPayloads['document:beforeReplace']) => {
      const tenant = tenantFor(event.collectionName)
      if (tenant !== undefined && getPath(event.document, tenant.field) === undefined) {
        const value = await tenantOf(tenant, event.user, event.collectionName)
        if (value !== null) {
          setPath(event.document, tenant.field, value)
        }
      }
    }, { stage: 'system' }),

    context.interceptors.on('document:beforeRead', async (event: WriteInterceptorPayloads['document:beforeRead']) => {
      const tenant = tenantFor(event.collectionName)
      if (tenant === undefined || bypasses(tenant, event)) {
        return
      }
      const value = await tenantOf(tenant, event.user, event.collectionName)
      if (value === null) {
        // a reference into a tenant collection of a user without tenant expands to null
        if (event.operation === 'expand') {
          event.scopes.push({ _id: { $in: [] } })
          return
        }
        throw noTenant(event.collectionName)
      }
      event.scopes.push({ [tenant.field]: value })
    }, { stage: 'system' }),
  ]
  return () => {
    for (const remove of removers) {
      remove()
    }
  }
}
