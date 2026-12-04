import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { H3 } from 'h3'
import { describe, expect, it } from 'vitest'
import { listRoutes } from '../src/http/routes'

// 3.0.0 (plan 12 phase 15): h3's internal `~routes` is read in one file only

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : [])
}

describe('the route list adapter', () => {
  it('lists the routes of an h3 app', () => {
    const app = new H3()
    app.get('/a/:id', () => 'a')
    app.post('/b', () => 'b')
    expect(listRoutes(app)).toEqual(['GET /a/:id', 'POST /b'])
  })

  it('is the only code that touches ~routes', () => {
    const root = join(import.meta.dirname, '../src')
    const touching = sources(root).filter(file => readFileSync(file, 'utf8').includes('~routes')).map(file => file.slice(root.length + 1))
    expect(touching).toEqual(['http/routes.ts'])
  })
})
