import type { H3 } from 'h3'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import type { MetricCategory, MongocampMetrics } from '../features/metrics'
import { MongocampError } from '../http/errors'

/**
 * The metrics of the four categories plus the Prometheus text. The routes answer 404 until the feature `metrics()` is used (it can be
 * switched on after the start). 3.0.0: the alias `/system/monitoring/jvm` of `runtime` is removed.
 */
export function registerMonitoringRoutes(app: H3, context: MongocampContext): void {
  const enabled = (): MongocampMetrics => {
    if (!context.metrics) {
      throw MongocampError.notFound('Not Found')
    }
    return context.metrics
  }
  const paths: Record<string, MetricCategory> = { runtime: 'runtime', system: 'system', mongodb: 'mongodb', events: 'events' }
  for (const [path, category] of Object.entries(paths)) {
    app.get(`/system/monitoring/${path}`, async (event) => {
      const metrics = enabled()
      await context.auth.requireAdmin(event.req)
      return jsonResponse(await metrics.json(category))
    })
  }
  app.get('/system/monitoring/prometheus', async (event) => {
    const metrics = enabled()
    await context.auth.requireAdmin(event.req)
    const { text, contentType } = await metrics.prometheus()
    return new Response(text, { headers: { 'content-type': contentType } })
  })
}
