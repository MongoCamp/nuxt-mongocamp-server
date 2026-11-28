import type { H3Event } from 'h3'
import { decodeAnyObject, parseJsonBody } from '../bson/json'
import { convertFields } from '../bson/request'
import { MongocampError } from './errors'

/** The request body as JSON (large integers exact); an empty or malformed body is a decode failure of the body (400, code 4001). */
export async function readJson(event: H3Event): Promise<unknown> {
  const text = await event.req.text()
  if (text.trim() === '') {
    throw MongocampError.decodeFailure('body')
  }
  return parseJsonBody(text)
}

/** A body that is a document or filter (`Map[String, Any]`): decoded like the Scala server and with the Extended JSON wrappers converted. */
export async function readDocumentBody(event: H3Event): Promise<Record<string, unknown>> {
  return convertFields(decodeAnyObject(await readJson(event)))
}
