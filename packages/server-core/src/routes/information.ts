import type { H3 } from 'h3'
import { instantString } from '../bson/iso-instant'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import { CoreVersion } from '../generated/core-version'

/** `InformationRoutes.scala`: `GET /version`, no authentication; 2.8.0 with the version of the core. */
export function registerInformationRoutes(app: H3, context: MongocampContext): void {
  app.get('/version', () => jsonResponse({
    name: context.version.name,
    version: context.version.version,
    builtAt: instantString(context.version.builtAt),
    core: { name: CoreVersion.name, version: CoreVersion.version },
  }))
}
