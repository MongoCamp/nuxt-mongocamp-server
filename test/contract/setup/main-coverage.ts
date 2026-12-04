import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import inspector from 'node:inspector/promises'
import { resolve } from 'node:path'
import type { Reporter, Vitest } from 'vitest/node'

/**
 * Coverage of the main contract server (3.0.0, plan 12 phase 4). The global setup starts the shared server in the main Vitest process,
 * where the V8 provider measures nothing: only the servers in the test workers were counted, so `test:contract:coverage` was below what
 * the suite covers. With coverage on, this reporter records precise V8 coverage of the main process and hands it to the provider like a
 * worker does (a coverage file per run), just before the provider builds the report.
 *
 * The global setup runs through Vite's module runner: a module is the body of an `AsyncFunction` (`"use strict";\n` + code), so the
 * offset of the code in the script source is passed as `startOffset`, as the workers do for their wrapper.
 */

interface ScriptCoverage {
  scriptId: string
  url: string
  functions: unknown[]
  startOffset?: number
}

interface CoverageProviderLike {
  coverageFilesDirectory?: string
  generateCoverage: (...args: unknown[]) => Promise<unknown>
  onAfterSuiteRun: (meta: { coverage: string, testFiles: string[], environment: string, projectName?: string }) => void
}

const included = '/packages/server-core/src/'

export default class MainServerCoverage implements Reporter {
  private session: inspector.Session | undefined
  private vitest: Vitest | undefined
  private patched = false

  async onInit(vitest: Vitest): Promise<void> {
    if (!vitest.config.coverage.enabled) {
      return
    }
    this.vitest = vitest
    this.session = new inspector.Session()
    this.session.connect()
    await this.session.post('Profiler.enable')
    await this.session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
    await this.session.post('Debugger.enable')
  }

  onTestRunStart(): void {
    const provider = (this.vitest as unknown as { coverageProvider?: CoverageProviderLike | null } | undefined)?.coverageProvider
    if (this.session === undefined || provider == null || this.patched) {
      return
    }
    this.patched = true
    const generate = provider.generateCoverage.bind(provider)
    provider.generateCoverage = async (...args: unknown[]) => {
      await this.handOver(provider)
      return generate(...args)
    }
  }

  private async handOver(provider: CoverageProviderLike): Promise<void> {
    const session = this.session!
    const coverage = await session.post('Profiler.takePreciseCoverage') as { result: ScriptCoverage[] }
    const result: ScriptCoverage[] = []
    for (const entry of coverage.result) {
      if (!entry.url.startsWith('file://') || !entry.url.includes(included) || entry.url.includes('/node_modules/')) {
        continue
      }
      const { scriptSource } = await session.post('Debugger.getScriptSource', { scriptId: entry.scriptId }) as { scriptSource: string }
      const marker = '"use strict";\n'
      const at = scriptSource.indexOf(marker)
      result.push({ ...entry, startOffset: at >= 0 ? at + marker.length : 0 })
    }
    if (result.length === 0 || provider.coverageFilesDirectory === undefined) {
      return
    }
    const filename = resolve(provider.coverageFilesDirectory, `coverage-main-${randomUUID()}.json`)
    await writeFile(filename, JSON.stringify({ result }), 'utf8')
    provider.onAfterSuiteRun({ coverage: filename, testFiles: ['<global setup>'], environment: 'ssr', projectName: this.vitest?.config.name })
  }
}
