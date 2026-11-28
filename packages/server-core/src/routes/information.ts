import type { H3 } from 'h3'
import { instantString } from '../bson/iso-instant'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'

/** `InformationRoutes.scala`: `GET /version`, no authentication. */
export function registerInformationRoutes(app: H3, context: MongocampContext): void {
  app.get('/version', () => jsonResponse({
    name: context.version.name,
    version: context.version.version,
    builtAt: instantString(context.version.builtAt),
  }))
}
