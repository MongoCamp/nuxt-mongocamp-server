/**
 * The `content-disposition` header of a file download (RFC 6266).
 *
 * A header value may only hold bytes, so a file name with characters outside printable ASCII cannot go in as it is: the
 * `Response` refused it ("Cannot convert argument to a ByteString") and the download answered 500 (an umlaut, also one
 * written as `a` + U+0308). Such a name gets an ASCII fallback in `filename` (accents dropped, every other character `_`)
 * and the exact name in `filename*` (RFC 5987: UTF-8, percent-encoded), which browsers prefer, like the Scala server
 * answered. A printable ASCII name stays as before: only `filename="…"`.
 */
export function contentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  if (/^[\x20-\x7E]*$/.test(filename)) {
    return `${disposition}; filename=${quoted(filename)}`
  }
  const fallback = filename.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\x20-\x7E]/g, '_')
  return `${disposition}; filename=${quoted(fallback)}; filename*=UTF-8''${extendedValue(filename)}`
}

/** A quoted-string: backslash and double quote escaped. */
function quoted(text: string): string {
  return `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

/** The value of `filename*`: UTF-8, everything but RFC 5987's attr-char percent-encoded. */
function extendedValue(text: string): string {
  return encodeURIComponent(text).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}
