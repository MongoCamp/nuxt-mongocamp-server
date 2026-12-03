/**
 * The type of a file from its first bytes (2.11.0, declared buckets with `mimeTypes`): the name and the header of an upload can lie, the
 * content cannot. Known binary formats by their signature; text (UTF-8 without NUL bytes) is `text/plain`, an SVG `image/svg+xml`;
 * anything else `application/octet-stream`.
 */

/** How many bytes the sniffer looks at. */
export const SniffBytes = 512

const signatures: Array<{ type: string, offset?: number, bytes: number[] | string }> = [
  { type: 'image/png', bytes: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] },
  { type: 'image/jpeg', bytes: [0xFF, 0xD8, 0xFF] },
  { type: 'image/gif', bytes: 'GIF87a' },
  { type: 'image/gif', bytes: 'GIF89a' },
  { type: 'image/bmp', bytes: 'BM' },
  { type: 'image/tiff', bytes: [0x49, 0x49, 0x2A, 0x00] },
  { type: 'image/tiff', bytes: [0x4D, 0x4D, 0x00, 0x2A] },
  { type: 'image/x-icon', bytes: [0x00, 0x00, 0x01, 0x00] },
  { type: 'image/avif', offset: 4, bytes: 'ftypavif' },
  { type: 'image/heic', offset: 4, bytes: 'ftypheic' },
  { type: 'video/mp4', offset: 4, bytes: 'ftypisom' },
  { type: 'video/mp4', offset: 4, bytes: 'ftypmp42' },
  { type: 'video/quicktime', offset: 4, bytes: 'ftypqt' },
  { type: 'application/pdf', bytes: '%PDF-' },
  { type: 'application/zip', bytes: [0x50, 0x4B, 0x03, 0x04] },
  { type: 'application/gzip', bytes: [0x1F, 0x8B] },
  { type: 'application/x-7z-compressed', bytes: [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C] },
  { type: 'application/x-msdownload', bytes: 'MZ' },
  { type: 'application/x-executable', bytes: [0x7F, 0x45, 0x4C, 0x46] },
  { type: 'application/wasm', bytes: [0x00, 0x61, 0x73, 0x6D] },
  { type: 'audio/mpeg', bytes: 'ID3' },
  { type: 'audio/ogg', bytes: 'OggS' },
  { type: 'audio/flac', bytes: 'fLaC' },
]

function matches(head: Uint8Array, offset: number, bytes: number[] | string): boolean {
  const expected = typeof bytes === 'string' ? [...bytes].map(char => char.charCodeAt(0)) : bytes
  return head.length >= offset + expected.length && expected.every((byte, index) => head[offset + index] === byte)
}

function isText(head: Uint8Array): boolean {
  if (head.includes(0)) {
    return false
  }
  try {
    // a multi-byte character cut at the end of the head is fine
    new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, Math.max(0, head.length - 3)))
    return true
  }
  catch {
    return false
  }
}

/** The type of the content (see above). */
export function sniffMimeType(head: Uint8Array): string {
  if (head.length >= 12 && matches(head, 0, 'RIFF') && matches(head, 8, 'WEBP')) {
    return 'image/webp'
  }
  for (const signature of signatures) {
    if (matches(head, signature.offset ?? 0, signature.bytes)) {
      return signature.type
    }
  }
  if (head.length > 0 && isText(head)) {
    const text = new TextDecoder().decode(head).trimStart().toLowerCase()
    if (text.startsWith('<svg') || (text.startsWith('<?xml') && text.includes('<svg'))) {
      return 'image/svg+xml'
    }
    return 'text/plain'
  }
  return 'application/octet-stream'
}

/** Whether a type matches a pattern (`image/png`, `image/*`, `*`). */
export function mimeTypeMatches(type: string, pattern: string): boolean {
  const normalized = pattern.trim().toLowerCase()
  if (normalized === '*' || normalized === '*/*') {
    return true
  }
  return normalized.endsWith('/*') ? type.startsWith(normalized.slice(0, -1)) : type === normalized
}

const textual = (type: string) => type.startsWith('text/') || ['application/json', 'application/xml', 'application/javascript', 'application/x-ndjson', 'image/svg+xml'].includes(type)

/**
 * Whether the content of an upload is one of the allowed types: the sniffed type, or for text the type of the file name when that is a text
 * format (`text/csv`, `application/json`). Answers the accepted type, undefined when refused.
 */
export function acceptedMimeType(head: Uint8Array, nameType: string | undefined, allowed: readonly string[]): string | undefined {
  const sniffed = sniffMimeType(head)
  if (allowed.some(pattern => mimeTypeMatches(sniffed, pattern))) {
    return sniffed
  }
  if (sniffed === 'text/plain' && nameType !== undefined && textual(nameType) && allowed.some(pattern => mimeTypeMatches(nameType, pattern))) {
    return nameType
  }
  return undefined
}
