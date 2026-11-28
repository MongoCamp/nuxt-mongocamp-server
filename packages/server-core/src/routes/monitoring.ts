import type { H3 } from 'h3'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import type { MetricCategory } from '../plugins/metrics'

/** `MetricsRoutes.scala` (`jvmMetrics`, `systemMetrics`, `mongoDbMetrics`, `eventMetrics`) plus the Prometheus text; only with `METRICS_ENABLED`. */
export function registerMonitoringRoutes(app: H3, context: MongocampContext): void {
  const metrics = context.metrics
  if (!metrics) {
    return
  }
  const paths: Record<string, MetricCategory> = { jvm: 'jvm', system: 'system', mongodb: 'mongodb', events: 'events' }
  for (const [path, category] of Object.entries(paths)) {
    app.get(`/system/monitoring/${path}`, async (event) => {
      await context.auth.requireAdmin(event.req)
      return jsonResponse(await metrics.json(category))
    })
  }
  app.get('/system/monitoring/prometheus', async (event) => {
    await context.auth.requireAdmin(event.req)
    const { text, contentType } = await metrics.prometheus()
    return new Response(text, { headers: { 'content-type': contentType } })
  })
}
