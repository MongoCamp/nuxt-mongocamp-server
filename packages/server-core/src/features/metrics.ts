import { statfsSync } from 'node:fs'
import { availableParallelism, loadavg } from 'node:os'
import type { MetricObjectWithValues, MetricValue } from '@prometheus-io/client'
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client'
import type { Document, MongoClient } from 'mongodb'
import { Double, Int32, Long } from 'mongodb'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'

/**
 * `mongocamp-plugin-micrometer` on `@prometheus-io/client` (the successor of prom-client): four categories with the endpoints
 * `/system/monitoring/{runtime,system,mongodb,events}` in the `Metric` / `Measurement` shape of the plugin, a Prometheus text endpoint, and
 * snapshots in the collections `monitoring_*` every `LOGGING_METRICS_MONGODB_STEP` (the document shape of micrometer-mongodb).
 *
 * The category `runtime` holds the numbers of the Node runtime (`nodejs_*`): heap, event loop, gc, handles. Until 2.1.0 it was named `jvm`;
 * `/system/monitoring/jvm` and `LOGGING_METRICS_MONGODB_JVM` stay as deprecated aliases until 3.0.
 */

export type MetricCategory = 'runtime' | 'system' | 'mongodb' | 'events'
export const MetricCategories: MetricCategory[] = ['runtime', 'system', 'mongodb', 'events']

/** The collections of the snapshots, as the Scala plugin named them (without prefix). */
export const MonitoringCollections: Record<MetricCategory, string> = { runtime: 'monitoring_runtime', system: 'monitoring_system', mongodb: 'monitoring_mongo_db', events: 'monitoring_event' }

export interface Measurement {
  statisticType: string
  value: number
}

/** `Metric` of the plugin; `tags` are the labels of the metric (Micrometer had one meter per tag set). */
export interface Metric {
  name: string
  metricsType: string
  description: string
  baseUnit: string
  measurements: Measurement[]
  tags: Record<string, string>
}

const baseUnitOf = (name: string) => (name.endsWith('_seconds') || name.endsWith('_seconds_total') ? 'seconds' : name.endsWith('_bytes') || name.endsWith('_bytes_total') ? 'bytes' : '')

function labelsOf(value: MetricValue<string>, without: string[] = []): Record<string, string> {
  return Object.fromEntries(Object.entries(value.labels ?? {}).filter(([key]) => !without.includes(key)).map(([key, entry]) => [key, String(entry)]))
}

const labelKey = (labels: Record<string, string>) => JSON.stringify(Object.entries(labels).sort())

/** The JSON of a registry in the shape of the plugin: gauges VALUE, counters COUNT, histograms and summaries COUNT and TOTAL(_TIME). */
export function toMetrics(entries: MetricObjectWithValues<MetricValue<string>>[]): Metric[] {
  const metrics: Metric[] = []
  for (const entry of entries) {
    const baseUnit = baseUnitOf(entry.name)
    const base = { name: entry.name, description: entry.help, baseUnit }
    const type = String(entry.type)
    if (type === 'histogram' || type === 'summary') {
      const groups = new Map<string, { tags: Record<string, string>, count: number, sum: number }>()
      for (const value of entry.values) {
        const metricName = (value as { metricName?: string }).metricName ?? ''
        const tags = labelsOf(value, ['le', 'quantile'])
        const key = labelKey(tags)
        const group = groups.get(key) ?? { tags, count: 0, sum: 0 }
        if (metricName.endsWith('_count')) {
          group.count = value.value
        }
        else if (metricName.endsWith('_sum')) {
          group.sum = value.value
        }
        groups.set(key, group)
      }
      const timer = baseUnit === 'seconds'
      for (const group of groups.values()) {
        metrics.push({
          ...base,
          metricsType: timer ? 'TIMER' : 'DISTRIBUTION_SUMMARY',
          measurements: [{ statisticType: 'COUNT', value: group.count }, { statisticType: timer ? 'TOTAL_TIME' : 'TOTAL', value: group.sum }],
          tags: group.tags,
        })
      }
      continue
    }
    for (const value of entry.values) {
      metrics.push({
        ...base,
        metricsType: type === 'counter' ? 'COUNTER' : 'GAUGE',
        measurements: [{ statisticType: type === 'counter' ? 'COUNT' : 'VALUE', value: value.value }],
        tags: labelsOf(value),
      })
    }
  }
  return metrics
}

/** A snapshot document of micrometer-mongodb: `{ date, <name>: { metricType, tags, value | count | sum, count, mean } }`. */
export function snapshotDocument(metrics: Metric[], date = new Date()): Document {
  const document: Document = {}
  for (const metric of metrics) {
    const suffix = Object.entries(metric.tags).map(([key, value]) => `${key}_${value}`).join('_').replaceAll(/[.$\s]/g, '_')
    const key = suffix ? `${metric.name}__${suffix}` : metric.name
    const measurement = (type: string) => metric.measurements.find(entry => entry.statisticType === type)?.value ?? 0
    const fields: Document = { metricType: metric.metricsType.toLowerCase(), tags: metric.tags }
    if (metric.metricsType === 'GAUGE') {
      fields.value = measurement('VALUE')
    }
    else if (metric.metricsType === 'COUNTER') {
      fields.count = measurement('COUNT')
    }
    else {
      const count = measurement('COUNT')
      const sum = measurement(metric.metricsType === 'TIMER' ? 'TOTAL_TIME' : 'TOTAL')
      Object.assign(fields, { sum, count, mean: count > 0 ? sum / count : 0 })
    }
    if (Object.values(fields).every(value => typeof value !== 'number' || Number.isFinite(value))) {
      document[key] = fields
    }
  }
  return { ...document, date }
}

function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return value
  }
  if (value instanceof Long || value instanceof Int32 || value instanceof Double) {
    return Number(value.valueOf())
  }
  return undefined
}

function pathValue(document: Document | undefined, path: string): number | undefined {
  let current: unknown = document
  for (const part of path.split('.')) {
    current = current && typeof current === 'object' ? (current as Document)[part] : undefined
  }
  return numberOf(current)
}

/** Reads a value at most once per second for the gauges of one scrape. */
function cached<T>(read: () => Promise<T>): () => Promise<T | undefined> {
  let last: { at: number, value: Promise<T | undefined> } | undefined
  return () => {
    if (!last || Date.now() - last.at > 1000) {
      last = { at: Date.now(), value: read().catch(() => undefined) }
    }
    return last.value
  }
}

/** Gauges for fields of a document that `read` delivers, labelled with `labels`. */
function documentGauges(registry: Registry, fields: Record<string, string>, read: () => Promise<Array<{ labels: Record<string, string>, document: Document | undefined }>>, labelNames: string[] = []): void {
  for (const [name, path] of Object.entries(fields)) {
    new Gauge({
      name,
      help: `${path} of MongoDB`,
      labelNames,
      registers: [registry],
      async collect() {
        for (const { labels, document } of await read()) {
          const value = pathValue(document, path)
          if (value !== undefined) {
            this.set(labels, value)
          }
        }
      },
    })
  }
}

export class MongocampMetrics {
  readonly runtime = new Registry()
  readonly mongodb = new Registry()
  readonly events = new Registry()
  private readonly cleanups: Array<() => void> = []
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(private readonly context: MongocampContext) {
    collectDefaultMetrics({ register: this.runtime })
    this.systemMetrics()
    this.mongoMetrics()
    this.eventMetrics()
  }

  private systemMetrics(): void {
    const registers = [this.runtime]

    new Gauge({ name: 'system_cpu_count', help: 'number of processors', registers, collect() {
      this.set(availableParallelism())
    } })

    new Gauge({ name: 'system_load_average_1m', help: 'load average of the last minute', registers, collect() {
      this.set(loadavg()[0] ?? 0)
    } })

    new Gauge({ name: 'process_uptime_seconds', help: 'uptime of the process', registers, collect() {
      this.set(process.uptime())
    } })
    const disk = () => {
      try {
        return statfsSync('/')
      }
      catch {
        return undefined
      }
    }

    new Gauge({ name: 'disk_total_bytes', help: 'size of the disk of /', registers, collect() {
      const stats = disk()
      if (stats) {
        this.set(stats.blocks * stats.bsize)
      }
    } })

    new Gauge({ name: 'disk_free_bytes', help: 'free space of the disk of /', registers, collect() {
      const stats = disk()
      if (stats) {
        this.set(stats.bavail * stats.bsize)
      }
    } })
  }

  private mongoMetrics(): void {
    const { config, database } = this.context
    const registry = this.mongodb
    const serverStatus = cached(() => database.db('admin').command({ serverStatus: 1 }))
    const status = async () => [{ labels: {}, document: await serverStatus() }]
    const prefix = 'mongodb_server_status_'
    if (config.boolean(ConfigKeys.MetricsMongoDbServer)) {
      documentGauges(registry, { [`${prefix}uptime_seconds`]: 'uptime', [`${prefix}mem_resident_megabytes`]: 'mem.resident', [`${prefix}mem_virtual_megabytes`]: 'mem.virtual' }, status)
    }
    if (config.boolean(ConfigKeys.MetricsMongoDbConnections)) {
      documentGauges(registry, { [`${prefix}connections_current`]: 'connections.current', [`${prefix}connections_available`]: 'connections.available', [`${prefix}connections_total_created`]: 'connections.totalCreated' }, status)
    }
    if (config.boolean(ConfigKeys.MetricsMongoDbNetwork)) {
      documentGauges(registry, { [`${prefix}network_bytes_in_bytes`]: 'network.bytesIn', [`${prefix}network_bytes_out_bytes`]: 'network.bytesOut', [`${prefix}network_requests`]: 'network.numRequests' }, status)
    }
    if (config.boolean(ConfigKeys.MetricsMongoDbOperation)) {
      documentGauges(registry, Object.fromEntries(['insert', 'query', 'update', 'delete', 'getmore', 'command'].map(operation => [`${prefix}operations_${operation}`, `opcounters.${operation}`])), status)
    }
    if (config.boolean(ConfigKeys.MetricsMongoDbDatabase)) {
      const stats = cached(() => database.db().command({ dbStats: 1 }))
      documentGauges(registry, {
        mongodb_database_collections: 'collections',
        mongodb_database_objects: 'objects',
        mongodb_database_data_size_bytes: 'dataSize',
        mongodb_database_storage_size_bytes: 'storageSize',
        mongodb_database_indexes: 'indexes',
        mongodb_database_index_size_bytes: 'indexSize',
      }, async () => [{ labels: { database: database.db().databaseName }, document: await stats() }], ['database'])
    }
    const collections = config.list(ConfigKeys.MetricsMongoDbCollections)
    if (collections.length > 0) {
      const stats = cached(() => Promise.all(collections.map(async collection => ({ labels: { collection }, document: await database.db().command({ collStats: collection }).catch(() => undefined) }))))
      documentGauges(registry, {
        mongodb_collection_count: 'count',
        mongodb_collection_size_bytes: 'size',
        mongodb_collection_avg_obj_size_bytes: 'avgObjSize',
        mongodb_collection_storage_size_bytes: 'storageSize',
        mongodb_collection_total_index_size_bytes: 'totalIndexSize',
      }, async () => (await stats()) ?? [], ['collection'])
    }
    const client: MongoClient = database.client
    if (config.boolean(ConfigKeys.MetricsMongoDbConnectionPool)) {
      const size = new Gauge({ name: 'mongodb_driver_pool_size', help: 'open connections of the driver', registers: [registry] })
      const checkedOut = new Gauge({ name: 'mongodb_driver_pool_checkedout', help: 'connections in use', registers: [registry] })
      this.listen(client, 'connectionCreated', () => size.inc())
      this.listen(client, 'connectionClosed', () => size.dec())
      this.listen(client, 'connectionCheckedOut', () => checkedOut.inc())
      this.listen(client, 'connectionCheckedIn', () => checkedOut.dec())
    }
    if (config.boolean(ConfigKeys.MetricsMongoDbCommand)) {
      const commands = new Histogram({ name: 'mongodb_driver_commands_seconds', help: 'commands of the driver', labelNames: ['command', 'status'], registers: [registry] })
      // connections created before (with a value stored only in the database) report their commands after they are replaced
      ;(client as unknown as { monitorCommands: boolean }).monitorCommands = true
      this.listen(client, 'commandSucceeded', (event: { commandName: string, duration: number }) => commands.observe({ command: event.commandName, status: 'SUCCESS' }, event.duration / 1000))
      this.listen(client, 'commandFailed', (event: { commandName: string, duration: number }) => commands.observe({ command: event.commandName, status: 'FAILED' }, event.duration / 1000))
    }
  }

  private listen<E>(client: MongoClient, name: string, listener: (event: E) => void): void {
    const emitter = client as unknown as { on: (name: string, listener: (event: E) => void) => void, off: (name: string, listener: (event: E) => void) => void }
    emitter.on(name, listener)
    this.cleanups.push(() => emitter.off(name, listener))
  }

  private eventMetrics(): void {
    const registers = [this.events]
    const events = new Counter({ name: 'event_total', help: 'published events of the server', labelNames: ['event'], registers })
    const requests = new Histogram({ name: 'event_http_request_completed_seconds', help: 'duration of the requests', labelNames: ['controller', 'method', 'status'], registers })
    this.cleanups.push(this.context.events.observe((name, payload) => {
      events.inc({ event: name })
      if (name === 'http:requestCompleted') {
        const request = payload as { controller: string, controllerMethod: string, durationMillis: number, responseCode: number }
        requests.observe({ controller: request.controller, method: request.controllerMethod, status: String(request.responseCode) }, request.durationMillis / 1000)
      }
    }))
  }

  async json(category: MetricCategory): Promise<Metric[]> {
    switch (category) {
      case 'runtime':
        return toMetrics((await this.runtime.getMetricsAsJSON()).filter(entry => entry.name.startsWith('nodejs_')))
      case 'system':
        return toMetrics((await this.runtime.getMetricsAsJSON()).filter(entry => !entry.name.startsWith('nodejs_')))
      case 'mongodb':
        return toMetrics(await this.mongodb.getMetricsAsJSON())
      case 'events':
        return toMetrics(await this.events.getMetricsAsJSON())
    }
  }

  async prometheus(): Promise<{ text: string, contentType: string }> {
    const merged = Registry.merge([this.runtime, this.mongodb, this.events])
    return { text: await merged.metrics(), contentType: merged.contentType }
  }

  /** Writes a snapshot of the enabled categories every `LOGGING_METRICS_MONGODB_STEP`. */
  startPersistence(): void {
    const { config } = this.context
    const enabled = MetricCategories.filter(category => category === 'runtime'
      // the deprecated LOGGING_METRICS_MONGODB_JVM switches the runtime snapshots on as well
      ? config.boolean(ConfigKeys.LoggingMetricsRuntime) || config.boolean(ConfigKeys.LoggingMetricsJvm)
      : config.boolean({
          system: ConfigKeys.LoggingMetricsSystem,
          mongodb: ConfigKeys.LoggingMetricsMongo,
          events: ConfigKeys.LoggingMetricsEvent,
        }[category]))
    if (enabled.length === 0) {
      return
    }
    this.timer = setInterval(() => {
      for (const category of enabled) {
        this.persist(category).catch(error => this.context.logger.error(`could not write the metrics ${category}`, error))
      }
    }, Math.max(config.number(ConfigKeys.LoggingMetricsStep), 100))
    this.timer.unref?.()
  }

  async persist(category: MetricCategory): Promise<void> {
    const document = snapshotDocument(await this.json(category))
    if (Object.keys(document).length > 1) {
      await this.context.database.db().collection(MonitoringCollections[category]).insertOne(document)
    }
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer)
    }
    this.cleanups.forEach(cleanup => cleanup())
    this.runtime.clear()
    this.mongodb.clear()
    this.events.clear()
  }
}
