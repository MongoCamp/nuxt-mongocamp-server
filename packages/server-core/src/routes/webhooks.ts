import type { H3 } from 'h3'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import type { WebhookEvent } from '../events/webhooks'
import { WebhookEvents, webhookJson } from '../events/webhooks'
import { MongocampError } from '../http/errors'
import { pathParam, queryParams, readJson } from '../http/input'
import type { JsonObject } from '../http/validate'
import { asObject, optionalBoolean, requiredString, stringList } from '../http/validate'

function events(value: unknown): Array<WebhookEvent | '*'> {
  const list = stringList(value, 'events')
  const unknown = list.filter(event => event !== '*' && !(WebhookEvents as readonly string[]).includes(event))
  if (list.length === 0 || unknown.length > 0) {
    throw MongocampError.badRequest(`events must be some of ${[...WebhookEvents, '*'].join(', ')}${unknown.length > 0 ? `: ${unknown.join(', ')}` : ''}`)
  }
  return list as Array<WebhookEvent | '*'>
}

/** A URL error of the webhook (no http(s), credentials) as 400. */
async function checked<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body()
  }
  catch (error) {
    throw error instanceof TypeError ? MongocampError.badRequest(error.message) : error
  }
}

function changes(object: JsonObject) {
  const active = optionalBoolean(object, 'active')
  const includeDocuments = optionalBoolean(object, 'includeDocuments')
  return {
    ...(object['url'] !== undefined ? { url: requiredString(object, 'url') } : {}),
    ...(object['events'] !== undefined ? { events: events(object['events']) } : {}),
    ...(object['collections'] !== undefined && object['collections'] !== null ? { collections: stringList(object['collections'], 'collections') } : {}),
    ...(active !== undefined ? { active } : {}),
    ...(includeDocuments !== undefined ? { includeDocuments } : {}),
  }
}

/** The webhooks for administrators (3.1.0, plan 12 phase 30); the secret is answered once, when the webhook is created. */
export function registerWebhookRoutes(app: H3, context: MongocampContext): void {
  const { auth } = context
  const webhooks = () => context.webhooks

  app.get('/system/webhooks', async (event) => {
    await auth.requireAdmin(event.req)
    // declared ones come from code (server.use(webhooks([...]))) and cannot be changed here
    return jsonResponse(webhooks().all().map(webhook => ({ ...webhookJson(webhook), declared: webhooks().isDeclared(webhook._id) })))
  })

  app.post('/system/webhooks', async (event) => {
    await auth.requireAdmin(event.req)
    const object = asObject(await readJson(event))
    const input = changes(object)
    if (input.url === undefined || input.events === undefined) {
      throw MongocampError.badRequest('a webhook needs url and events')
    }
    const created = await checked(() => webhooks().create({ ...input, url: input.url!, events: input.events! }))
    return jsonResponse(webhookJson(created, true))
  })

  app.get('/system/webhooks/:webhookId', async (event) => {
    await auth.requireAdmin(event.req)
    const found = await webhooks().get(pathParam(event, 'webhookId'))
    if (found === undefined) {
      throw MongocampError.notFound('could not find the webhook')
    }
    return jsonResponse(webhookJson(found))
  })

  app.patch('/system/webhooks/:webhookId', async (event) => {
    await auth.requireAdmin(event.req)
    const updated = await checked(async () => webhooks().update(pathParam(event, 'webhookId'), changes(asObject(await readJson(event)))))
    if (updated === undefined) {
      throw MongocampError.notFound('could not find the webhook')
    }
    return jsonResponse(webhookJson(updated))
  })

  app.delete('/system/webhooks/:webhookId', async (event) => {
    await auth.requireAdmin(event.req)
    if (!await webhooks().remove(pathParam(event, 'webhookId'))) {
      throw MongocampError.notFound('could not find the webhook')
    }
    return jsonResponse({ value: true })
  })

  app.get('/system/webhooks/:webhookId/deliveries', async (event) => {
    await auth.requireAdmin(event.req)
    const rows = Math.min(500, Math.max(1, Number(queryParams(event).get('rowsPerPage') ?? 50) || 50))
    const deliveries = await webhooks().deliveriesOf(pathParam(event, 'webhookId'), rows)
    return jsonResponse(deliveries.map(({ _id, ...delivery }) => ({ id: _id.toHexString(), ...delivery, at: delivery.at.toISOString() })))
  })
}
