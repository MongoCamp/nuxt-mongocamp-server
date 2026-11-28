import type { H3 } from 'h3'
import type { MongocampContext } from '../context'
import { instantString, jsonResponse } from '../json'

/** `InformationRoutes.scala`: `GET /version`, no authentication. */
export function registerInformationRoutes(app: H3, context: MongocampContext): void {
  app.get('/version', () => jsonResponse({
    name: context.version.name,
    version: context.version.version,
    builtAt: instantString(context.version.builtAt),
  }))
}
