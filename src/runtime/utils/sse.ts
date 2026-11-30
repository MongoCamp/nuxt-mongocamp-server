/**
 * A parser of Server-Sent Events for a stream read with `fetch` (2.3.0, live updates): `EventSource` cannot send the bearer token of the
 * session. Feed it the decoded text as it arrives; it calls `onEvent` for every complete event (comments are skipped).
 */

export interface SseEvent {
  id?: string
  event: string
  data: string
}

export function createSseParser(onEvent: (event: SseEvent) => void): (chunk: string) => void {
  let buffer = ''
  // a `\r` at the end of a chunk may be the first half of `\r\n` (2.5.0: before, a CRLF split over two chunks ended an event early)
  let carriedReturn = false
  return (chunk: string) => {
    let text = (carriedReturn ? '\r' : '') + chunk
    carriedReturn = text.endsWith('\r')
    if (carriedReturn) {
      text = text.slice(0, -1)
    }
    buffer += text.replace(/\r\n?/g, '\n')
    let end = buffer.indexOf('\n\n')
    while (end >= 0) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      let id: string | undefined
      let event = 'message'
      const data: string[] = []
      for (const line of block.split('\n')) {
        if (line === '' || line.startsWith(':')) {
          continue
        }
        const colon = line.indexOf(':')
        const field = colon < 0 ? line : line.slice(0, colon)
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
        if (field === 'id') {
          id = value
        }
        else if (field === 'event') {
          event = value
        }
        else if (field === 'data') {
          data.push(value)
        }
      }
      if (data.length > 0 || event !== 'message') {
        onEvent({ ...(id !== undefined ? { id } : {}), event, data: data.join('\n') })
      }
      end = buffer.indexOf('\n\n')
    }
  }
}
