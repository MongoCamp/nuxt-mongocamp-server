import { createHmac, randomUUID } from 'node:crypto'

/**
 * The token of a login (`AuthHolder.encodeToken`): an HS256 JWT that only identifies the user. The server never reads the claims back
 * (a token is validated against the token cache), so roles, grants and the api key are not in it: tokens stay small for cookies and
 * headers, and the long-lived api key is not exposed.
 */

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url')
}

export interface TokenClaims {
  user: string
  isAdmin: boolean
  expiresAt: Date
  issuer: string
}

export function encodeToken(claims: TokenClaims, secret: string, now: Date = new Date()): string {
  const header = { typ: 'JWT', alg: 'HS256' }
  const payload = {
    iss: claims.issuer,
    exp: Math.floor(claims.expiresAt.getTime() / 1000),
    iat: Math.floor(now.getTime() / 1000),
    // two tokens of a user in the same second would be identical otherwise, and revoking one would revoke the other
    jti: randomUUID(),
    user: claims.user,
    isAdmin: claims.isAdmin,
  }
  const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`
  const signature = createHmac('sha256', secret).update(unsigned).digest('base64url')
  return `${unsigned}.${signature}`
}
