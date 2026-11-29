// Converts the OpenAPI spec of the server (openapi/docs.yaml) to docs/public/openapi.json: the REST API pages render it, and the site
// serves it as download. The file is generated on every `dev` / `build`, so the reference never drifts from the spec.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parse } from 'yaml'

const source = new URL('../../openapi/docs.yaml', import.meta.url)
const target = new URL('../public/openapi.json', import.meta.url)

const spec = parse(readFileSync(source, 'utf8'))
spec.info = { ...spec.info, title: 'MongoCamp Server API' }
mkdirSync(new URL('.', target), { recursive: true })
writeFileSync(target, `${JSON.stringify(spec, null, 2)}\n`)
console.info(`openapi.json: ${Object.keys(spec.paths).length} paths, version ${spec.info.version}`)
