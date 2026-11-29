import { describe, expect, it } from 'vitest'
import { controllerName, findOperation } from '../src/http/operations'
import { remoteAddressOf } from '../src/http/request-events'
import { snapshotDocument, toMetrics } from '../src/features/metrics'
import { requestLogEntry } from '../src/features/request-logging'

// the pure parts of mongocamp-plugin-requestlogging (`DatabaseRequestLoggingElement`) and mongocamp-plugin-micrometer (`Metric`)

describe('operations of the OpenAPI spec', () => {
  it('finds the operation of a request with path parameters', () => {
    expect(findOperation('GET', '/mongodb/collections/accounts/documents')).toEqual({ operationId: 'listDocuments', tag: 'Document', summary: expect.any(String) })
    expect(findOperation('patch', '/mongodb/collections/a/documents/1/partial')?.operationId).toBe('updateDocumentPartial')
    expect(findOperation('GET', '/system/jobs/classes')?.operationId).toBe('possibleJobsList')
    expect(findOperation('GET', '/unknown')).toBeUndefined()
    expect(controllerName('Document')).toBe('Document')
    expect(controllerName('admin users')).toBe('AdminUsers')
  })

  it('takes the address of the client from the proxy headers', () => {
    expect(remoteAddressOf(new Request('http://x/', { headers: { 'x-forwarded-for': '10.0.0.1, 10.0.0.2' } }))).toBe('10.0.0.1')
    expect(remoteAddressOf(new Request('http://x/', { headers: { 'x-real-ip': '10.0.0.3' } }))).toBe('10.0.0.3')
    expect(remoteAddressOf(new Request('http://x/'))).toBe('NOT_SET')
  })
})

describe('request log entry (DatabaseRequestLoggingElement)', () => {
  it('starts with duration and response code -1', () => {
    const fields = { requestId: 'r1', httpMethod: 'GET', methodName: 'listDocuments', uri: 'http://x/a', remoteAddress: '1.2.3.4', userId: 'admin', controller: 'Document', controllerMethod: 'listDocuments', comment: 'c' }
    const date = new Date(0)
    expect(requestLogEntry(fields, date, { name: 'mongocamp-server', version: '1.0.0' }, 'host-1')).toEqual({
      date,
      applicationName: 'mongocamp-server',
      version: '1.0.0',
      containerName: 'host-1',
      ...fields,
      duration: -1,
      responseCode: -1,
    })
  })
})

describe('metrics in the shape of the plugin (Metric, Measurement)', () => {
  const json = [
    { name: 'nodejs_heap_size_used_bytes', help: 'heap', type: 'gauge', values: [{ value: 5, labels: {} }], aggregator: 'sum' },
    { name: 'event_total', help: 'events', type: 'counter', values: [{ value: 2, labels: { event: 'user:login' } }, { value: 1, labels: { event: 'document:create' } }], aggregator: 'sum' },
    {
      name: 'event_http_request_completed_seconds',
      help: 'requests',
      type: 'histogram',
      values: [
        { value: 1, labels: { le: 0.1, controller: 'Document' }, metricName: 'event_http_request_completed_seconds_bucket' },
        { value: 0.25, labels: { controller: 'Document' }, metricName: 'event_http_request_completed_seconds_sum' },
        { value: 2, labels: { controller: 'Document' }, metricName: 'event_http_request_completed_seconds_count' },
      ],
      aggregator: 'sum',
    },
  ] as never

  it('maps gauges, counters with labels and histograms', () => {
    const metrics = toMetrics(json)
    expect(metrics).toEqual([
      { name: 'nodejs_heap_size_used_bytes', description: 'heap', baseUnit: 'bytes', metricsType: 'GAUGE', measurements: [{ statisticType: 'VALUE', value: 5 }], tags: {} },
      { name: 'event_total', description: 'events', baseUnit: '', metricsType: 'COUNTER', measurements: [{ statisticType: 'COUNT', value: 2 }], tags: { event: 'user:login' } },
      { name: 'event_total', description: 'events', baseUnit: '', metricsType: 'COUNTER', measurements: [{ statisticType: 'COUNT', value: 1 }], tags: { event: 'document:create' } },
      { name: 'event_http_request_completed_seconds', description: 'requests', baseUnit: 'seconds', metricsType: 'TIMER', measurements: [{ statisticType: 'COUNT', value: 2 }, { statisticType: 'TOTAL_TIME', value: 0.25 }], tags: { controller: 'Document' } },
    ])
  })

  it('writes a snapshot document like micrometer-mongodb, field names without dots', () => {
    const date = new Date(0)
    const document = snapshotDocument(toMetrics(json), date)
    expect(document.date).toBe(date)
    expect(document.nodejs_heap_size_used_bytes).toEqual({ metricType: 'gauge', tags: {}, value: 5 })
    expect(document['event_total__event_user:login']).toEqual({ metricType: 'counter', tags: { event: 'user:login' }, count: 2 })
    expect(document.event_http_request_completed_seconds__controller_Document).toEqual({ metricType: 'timer', tags: { controller: 'Document' }, sum: 0.25, count: 2, mean: 0.125 })
    expect(Object.keys(document).every(key => !key.includes('.') && !key.startsWith('$'))).toBe(true)
  })
})
