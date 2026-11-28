import { bearer, request } from './target'

/** JSON requests against the target with a bearer token: status, headers and the parsed body (any JSON, the tests look into it). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function call(token: string, method: string, path: string, body?: unknown): Promise<{ status: number, headers: Headers, body: any }> {
  const response = await request(path, {
    method,
    headers: { ...bearer(token), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  const text = await response.text()
  let parsed: unknown = text
  try {
    parsed = text === '' ? undefined : JSON.parse(text)
  }
  catch {
    // not JSON
  }
  return { status: response.status, headers: response.headers, body: parsed }
}

export function documentsPath(collection: string, rest = ''): string {
  return `/mongodb/collections/${encodeURIComponent(collection)}/documents${rest}`
}
