import { ConfigKeys, tracing } from '@sfxcode/mongocamp-server-core'
import { definePlugin } from 'nitro'

/**
 * OpenTelemetry of the standalone server (2.11.0): with `OTEL_ENABLED=true` a Node tracer provider exports the spans of the core over
 * OTLP/HTTP to `OTEL_EXPORTER_OTLP_ENDPOINT` (default http://localhost:4318), service name `OTEL_SERVICE_NAME`. The SDK is imported only
 * then; an image that brings its own SDK leaves `OTEL_ENABLED` off and calls `server.use(tracing())` in a plugin of its own.
 */
export default definePlugin((nitroApp) => {
  nitroApp.hooks?.hook('mongocamp:ready', async (server) => {
    if (!server.context.config.boolean(ConfigKeys.OtelEnabled)) {
      return
    }
    const [{ NodeTracerProvider, BatchSpanProcessor }, { OTLPTraceExporter }] = await Promise.all([
      import('@opentelemetry/sdk-trace-node'),
      import('@opentelemetry/exporter-trace-otlp-http'),
    ])
    const provider = new NodeTracerProvider({ spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())] })
    // the global provider, the async context manager and the W3C propagator (traceparent)
    provider.register()
    await server.use(tracing())
    nitroApp.hooks?.hook('close', () => provider.shutdown())
  })
})
