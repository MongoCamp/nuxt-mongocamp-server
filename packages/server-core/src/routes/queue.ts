import type { H3 } from 'h3'
import { jsonResponse } from '../bson/json'
import type { MongocampContext } from '../context'
import { ErrorCodes } from '../http/error-codes'
import { MongocampError } from '../http/errors'
import { pathParam, queryParams } from '../http/input'
import { paginationHeaders, paginationInfo, readPaging, resolvePaging } from '../http/paging'
import type { QueuedJobState } from '../jobs/queue'

const States: readonly QueuedJobState[] = ['pending', 'running', 'done', 'failed']

/** The job queue for administrators (3.0.0, plan 12 phase 29): list, retry a failed job, delete a job that is not running. */
export function registerQueueRoutes(app: H3, context: MongocampContext): void {
  const { auth, queue } = context

  app.get('/system/queue', async (event) => {
    await auth.requireAdmin(event.req)
    const params = queryParams(event)
    const state = params.get('state') ?? undefined
    if (state !== undefined && !States.includes(state as QueuedJobState)) {
      throw MongocampError.badRequest(`state must be one of ${States.join(', ')}`)
    }
    const { rows, page, skip } = resolvePaging(readPaging(params))
    const { jobs, total } = await queue.list({ state: state as QueuedJobState | undefined, name: params.get('name') ?? undefined }, skip, rows)
    return jsonResponse(jobs, { headers: paginationHeaders(paginationInfo(total, rows, page)) })
  })

  app.post('/system/queue/:jobId/retry', async (event) => {
    await auth.requireAdmin(event.req)
    if (!await queue.retry(pathParam(event, 'jobId'))) {
      throw MongocampError.notFound('could not find a failed job with this id')
    }
    return jsonResponse({ value: true })
  })

  app.delete('/system/queue/:jobId', async (event) => {
    await auth.requireAdmin(event.req)
    const id = pathParam(event, 'jobId')
    if (!await queue.delete(id)) {
      // 3.1.0: a running job answers 409, so a UI can say why
      if (await queue.isRunning(id)) {
        throw new MongocampError('the job is running and cannot be deleted', 409, ErrorCodes.jobRunning)
      }
      throw MongocampError.notFound('could not find a job with this id')
    }
    return jsonResponse({ value: true })
  })
}
