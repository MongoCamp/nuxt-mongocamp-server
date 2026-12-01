import { describe, expect, it } from 'vitest'
import { contentDisposition } from '../src/http/content-disposition'

describe('contentDisposition', () => {
  it('keeps a printable ASCII name as before', () => {
    expect(contentDisposition('attachment', 'myFileName.txt')).toBe('attachment; filename="myFileName.txt"')
    expect(contentDisposition('inline', 'mongocamp.png')).toBe('inline; filename="mongocamp.png"')
  })

  it('escapes quotes and backslashes in the quoted name', () => {
    expect(contentDisposition('attachment', 'a "b" \\c.txt')).toBe('attachment; filename="a \\"b\\" \\\\c.txt"')
  })

  it('gives a non-ASCII name an ASCII fallback and the exact name in filename*', () => {
    expect(contentDisposition('inline', 'größe.png')).toBe('inline; filename="gro_e.png"; filename*=UTF-8\'\'gr%C3%B6%C3%9Fe.png')
  })

  it('handles a decomposed umlaut (a + U+0308), as macOS writes file names', () => {
    const name = 'die-burg-wächst.png'
    expect(contentDisposition('inline', name)).toBe('inline; filename="die-burg-wachst.png"; filename*=UTF-8\'\'die-burg-wa%CC%88chst.png')
  })

  it('percent-encodes what RFC 5987 does not allow unencoded', () => {
    expect(contentDisposition('attachment', 'été (1)*\'.txt')).toBe('attachment; filename="ete (1)*\'.txt"; filename*=UTF-8\'\'%C3%A9t%C3%A9%20%281%29%2A%27.txt')
  })

  it('never puts control characters into the header', () => {
    expect(contentDisposition('attachment', 'a\r\nb.txt')).toBe('attachment; filename="a__b.txt"; filename*=UTF-8\'\'a%0D%0Ab.txt')
  })

  it('gives values a Response accepts as header (the 500 of 2.6.0)', () => {
    for (const name of ['größe.png', 'die-burg-wächst.png', '地図.png', 'emoji-🐉.gif', 'a\r\nb.txt']) {
      expect(() => new Response('', { headers: { 'content-disposition': contentDisposition('inline', name) } })).not.toThrow()
    }
  })
})
