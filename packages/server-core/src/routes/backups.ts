import type { H3 } from 'h3'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import { MongocampError } from '../http/errors'
import { listBackups, runBackup } from '../jobs/backup'

/**
 * The backups (2.11.0), for administrators: `GET /system/backups` lists the manifests (newest first), `POST /system/backups` writes one now
 * (409 while another instance writes one). Restores are done with `mongocamp restore`, into a new database by default.
 */
export function registerBackupRoutes(app: H3, context: MongocampContext): void {
  app.get('/system/backups', async (event) => {
    await context.auth.requireAdmin(event.req)
    return jsonResponse(await listBackups(context))
  })

  app.post('/system/backups', async (event) => {
    await context.auth.requireAdmin(event.req)
    const manifest = await runBackup(context)
    if (manifest === undefined) {
      throw new MongocampError('a backup is running in another instance', 409)
    }
    return jsonResponse(manifest)
  })
}
