import type { H3 } from 'h3'

/**
 * The registered routes of an h3 app as `METHOD /path/:param` (3.0.0): the only place that reads h3's internal route list `~routes`. h3 2
 * has no public API for it; when an update changes the field, this adapter fails (and the contract test that compares the routes with the
 * OpenAPI spec fails loudly) instead of route registration breaking silently. Registration itself uses the public API (`app.get(...)`).
 */
export function listRoutes(app: H3): string[] {
  const routes = (app as unknown as { '~routes'?: Array<{ route?: string, method?: string }> })['~routes']
  if (!Array.isArray(routes)) {
    throw new TypeError('listRoutes: the h3 app has no route list (~routes) any more; adapt http/routes.ts to the h3 version')
  }
  return routes.filter(route => route.route && route.method).map(route => `${route.method} ${route.route}`)
}
