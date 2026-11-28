import type { H3 } from 'h3'
import { ConfigKeys } from '../config/definitions'
import type { MongocampContext } from '../context'
import { openApiYaml } from '../generated/docs'

/** Pinned version of the API reference UI (loaded from the CDN, no dependency of the server). */
export const ScalarVersion = '1.78.1'

/**
 * The spec with the name and version of this server and a server entry for the path the API is served at: `x-forwarded-prefix` (set by
 * the Nuxt module for the embedded server and by reverse proxies), else the root.
 */
export function servedSpec(name: string, version: string, prefix: string | null): string {
  const base = prefix && prefix.startsWith('/') ? prefix.replace(/\/+$/, '') || '/' : '/'
  return openApiYaml
    .replace(/^info:\n(?:[ \t].*\n)*/m, `info:\n  title: ${JSON.stringify(name)}\n  version: ${JSON.stringify(version)}\n`)
    .replace(/^paths:/m, `servers:\n  - url: ${JSON.stringify(base)}\npaths:`)
}

/** The API reference (Scalar) for the spec next to it; the link works below any prefix. */
export function referencePage(specUrl: string, title: string): string {
  return `<!doctype html>
<html>
  <head>
    <title>${title}</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <script id="api-reference" data-url="${specUrl}"></script>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@${ScalarVersion}"></script>
  </body>
</html>
`
}

/** `ApiDocsRoutes.scala`: `GET /docs/docs.yaml` with `DOCS_OPENAPI` or `DOCS_SWAGGER`, the UI at `/docs` with `DOCS_SWAGGER` (Scalar instead of Swagger UI). */
export function registerDocsRoutes(app: H3, context: MongocampContext): void {
  const { config, version } = context
  const swagger = config.boolean(ConfigKeys.DocsSwagger)
  if (!swagger && !config.boolean(ConfigKeys.DocsOpenApi)) {
    return
  }
  app.get('/docs/docs.yaml', (event) => {
    const text = servedSpec(version.name, version.version, event.req.headers.get('x-forwarded-prefix'))
    return new Response(text, { headers: { 'content-type': 'text/yaml', 'content-disposition': 'inline; filename="docs.yaml"' } })
  })
  if (swagger) {
    // `/docs` and `/docs/` reach the same route; the relative link to the spec depends on the trailing slash
    app.get('/docs', (event) => {
      const specUrl = new URL(event.req.url).pathname.endsWith('/') ? 'docs.yaml' : 'docs/docs.yaml'
      return new Response(referencePage(specUrl, `${version.name} ${version.version}`), { headers: { 'content-type': 'text/html; charset=utf-8' } })
    })
  }
}
