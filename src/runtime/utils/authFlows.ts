import type { AuthApi, LoginResult, RegisterRequest, Session } from '../api'

/**
 * The auth flows of 3.0 for a client (plan 12 phase 28): registration, e-mail verification, password reset, login by link or code, the
 * sessions of the user. One implementation for `useMongocampAuth()` of the module and `createMongocampClient()` of the standalone client;
 * every call throws a `MongocampRequestError` on an error answer. The routes exist only when the server switched the flow on
 * (`AUTH_REGISTRATION`, `AUTH_PASSWORD_RESET`, `AUTH_PASSWORDLESS`, `AUTH_SESSIONS`), otherwise a call answers 404.
 */

export type RegisterInput = RegisterRequest

/** A magic link (`token` of its URL) or the address and the 6-digit code of the mail. */
export type LinkLogin = { token: string } | { email: string, code: string }

export interface AuthFlows {
  /** Registers a user; the same answer whether or not the address is known (a verification mail goes to a new one). */
  register: (input: RegisterInput) => Promise<void>
  /** Confirms the address with the token of the verification mail. */
  verifyEmail: (token: string) => Promise<void>
  /** Sends the verification mail again. */
  requestEmailVerification: (email: string) => Promise<void>
  /** Sends a reset link to the address (same answer for every address). */
  requestPasswordReset: (email: string) => Promise<void>
  /** Sets a new password with the token of the reset mail; the other logins of the user end. */
  resetPassword: (token: string, password: string) => Promise<void>
  /** Sends a login link with a code to the address (same answer for every address). */
  requestLoginLink: (email: string) => Promise<void>
  /** Logs in with the link or the code; the answer is the one of a login. */
  loginWithLink: (login: LinkLogin) => Promise<LoginResult>
  /** The sessions of the logged in user (`AUTH_SESSIONS`); `current` marks this one. */
  sessions: () => Promise<Session[]>
  /** Ends one session of the user. */
  revokeSession: (id: string) => Promise<void>
  /** Ends every session of the user (logout everywhere, this one too). */
  revokeAllSessions: () => Promise<void>
}

export function createAuthFlows(authApi: AuthApi): AuthFlows {
  return {
    register: async (input) => {
      await authApi.registerUser({ registerRequest: input })
    },
    verifyEmail: async (token) => {
      await authApi.verifyEmail({ tokenRequest: { token } })
    },
    requestEmailVerification: async (email) => {
      await authApi.requestEmailVerification({ emailRequest: { email } })
    },
    requestPasswordReset: async (email) => {
      await authApi.requestPasswordReset({ emailRequest: { email } })
    },
    resetPassword: async (token, password) => {
      await authApi.resetPassword({ resetPasswordRequest: { token, password } })
    },
    requestLoginLink: async (email) => {
      await authApi.requestLoginLink({ emailRequest: { email } })
    },
    loginWithLink: login => authApi.loginWithLink({ passwordlessLoginRequest: login }),
    sessions: () => authApi.listSessions(),
    revokeSession: async (id) => {
      await authApi.revokeSession({ sessionId: id })
    },
    revokeAllSessions: async () => {
      await authApi.revokeSessions()
    },
  }
}
