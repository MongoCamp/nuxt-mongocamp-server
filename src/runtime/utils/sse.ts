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
  return (chunk: string) => {
    buffer += chunk.replace(/\r\n?/g, '\n')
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
