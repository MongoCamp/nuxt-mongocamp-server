/**
 * Response compression (3.0.0, plan 12 phase 20; `RESPONSE_COMPRESSION`, off by default — a proxy usually compresses). A JSON, YAML, text,
 * CSV or NDJSON answer (of at least `MinCompressedBytes` when its length is known) is sent gzip (or deflate) encoded when the request accepts it; streams (live
 * updates), files, ranges and answers that are encoded already stay as they are. The answer is otherwise unchanged.
 */

/** Smaller answers are not worth the work. */
export const MinCompressedBytes = 1024

const compressible = /^(?:application\/(?:json|x-ndjson|yaml|x-yaml)|text\/(?:plain|csv|yaml|html))/i

function acceptedEncoding(request: Request): 'gzip' | 'deflate' | undefined {
  const accepted = (request.headers.get('accept-encoding') ?? '').toLowerCase().split(',').map(entry => entry.trim())
  const allows = (name: string) => accepted.some(entry => entry === name || (entry.startsWith(`${name};`) && !/q=0(?:\.0*)?$/.test(entry)))
  return allows('gzip') ? 'gzip' : allows('deflate') ? 'deflate' : undefined
}

export function compressResponse(request: Request, response: Response): Response {
  const encoding = acceptedEncoding(request)
  const type = response.headers.get('content-type') ?? ''
  if (encoding === undefined || request.method === 'HEAD' || response.body === null || response.status === 204 || response.status === 206
    || response.headers.has('content-encoding') || !compressible.test(type)) {
    return response
  }
  // a stream (export, download) is compressed as it is read, never buffered; a small answer of known length stays as it is
  const length = Number(response.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(length) && length < MinCompressedBytes) {
    return response
  }
  const headers = new Headers(response.headers)
  const compressed = new Response(response.body.pipeThrough(new CompressionStream(encoding)))
  headers.set('content-encoding', encoding)
  headers.delete('content-length')
  const vary = headers.get('vary')
  if (vary === null || !vary.toLowerCase().split(',').some(entry => entry.trim() === 'accept-encoding')) {
    headers.set('vary', vary === null ? 'Accept-Encoding' : `${vary}, Accept-Encoding`)
  }
  return new Response(compressed.body, { status: response.status, statusText: response.statusText, headers })
}
