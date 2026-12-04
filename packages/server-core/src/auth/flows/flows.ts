import { ConfigKeys } from '../../config/definitions'
import type { ConfigStore } from '../../config/store'
import type { AuthMail, EventBus } from '../../events/bus'
import { ErrorCodes } from '../../http/error-codes'
import { MongocampError } from '../../http/errors'
import type { MongocampLogger } from '../../logger'
import type { MongoAuthHolder } from '../holder'
import type { UserInformation } from '../model'
import { hashPassword } from '../password'
import { normalizeEmail } from '../requests'
import type { AuthService } from '../service'
import type { AuthTokenDocument } from './tokens'
import { AuthTokenStore } from './tokens'

/**
 * Self-registration, e-mail verification and password reset (3.0.0, plan 12 phase 24), all opt-in:
 *
 * - `AUTH_REGISTRATION`: `off` (default, no routes), `open` (anyone registers with an e-mail address and gets a verification mail),
 *   `invite` (only with the token of an invitation an administrator sent; the address is verified by it);
 * - `AUTH_PASSWORD_RESET`: a reset link by mail;
 * - `AUTH_REQUIRE_VERIFIED_EMAIL`: a user with an unverified address cannot log in (users without an address are not affected).
 *
 * The answers never tell whether an address is known (always the same answer); mails go out through the event `auth:mail` (not awaited,
 * so the time of an answer does not tell either). Tokens are single-use and expire (`auth/flows/tokens.ts`).
 */

export type RegistrationMode = 'off' | 'open' | 'invite'

export interface Registration {
  email: string
  password: string
  userId?: string | undefined
  displayName?: string | undefined
  inviteToken?: string | undefined
}

/** Wrong codes of a magic link before it ends. */
export const MaxCodeAttempts = 5

/** At most one mail of a kind per address within this time. */
export const MailIntervalMillis = 60_000

const linkPaths: Record<AuthMail['kind'], string> = { verify: '/verify-email', reset: '/reset-password', invite: '/register', magic: '/login-link' }

export class AuthFlows {
  readonly tokens: AuthTokenStore
  private warnedNoMail = false

  constructor(
    private readonly auth: AuthService,
    private readonly holder: MongoAuthHolder,
    private readonly config: ConfigStore,
    private readonly events: EventBus,
    private readonly logger: MongocampLogger,
  ) {
    this.tokens = new AuthTokenStore(holder.database)
  }

  get registration(): RegistrationMode {
    const mode = this.config.string(ConfigKeys.AuthRegistration).trim().toLowerCase()
    return mode === 'open' || mode === 'invite' ? mode : 'off'
  }

  get passwordReset(): boolean {
    return this.config.boolean(ConfigKeys.AuthPasswordReset)
  }

  get passwordless(): boolean {
    return this.config.boolean(ConfigKeys.AuthPasswordless)
  }

  /** The listener of `auth:mail` usually comes later (the Nitro hooks connect after the start): a mail without one warns once. */
  async initialize(): Promise<void> {
    await this.tokens.createIndexes()
  }

  checkPassword(password: string): void {
    const min = this.config.number(ConfigKeys.AuthPasswordMinLength)
    if (password.length < min) {
      throw MongocampError.validation([{ path: 'password', message: `at least ${min} characters` }], 'the password is too short')
    }
  }

  /** The link of the application for a token. */
  link(kind: AuthMail['kind'], token: string, request: Request): string {
    const base = this.config.string(ConfigKeys.AuthAppUrl).trim().replace(/\/+$/, '') || new URL(request.url).origin
    return `${base}${linkPaths[kind]}?token=${encodeURIComponent(token)}`
  }

  private mail(mail: AuthMail): void {
    if (!this.events.has('auth:mail') && !this.warnedNoMail) {
      this.warnedNoMail = true
      this.logger.warn(`[mongocamp] a mail (${mail.kind}) was not sent: no listener of the event auth:mail`)
    }
    this.events.publish('auth:mail', mail)
  }

  private recipient(user: UserInformation): NonNullable<AuthMail['user']> {
    return { userId: user.userId, ...(user.displayName !== undefined ? { displayName: user.displayName } : {}) }
  }

  /**
   * Runs the work of a known address after the answer (3.0.0): known and unknown addresses answer in the same time. Failures are logged.
   */
  private later(work: () => Promise<void>): void {
    void work().catch(error => this.logger.error('[mongocamp] an auth mail could not be prepared', error))
  }

  /** Sends a verification mail to a user with an unverified address (nothing otherwise). */
  async sendVerification(user: UserInformation, request: Request): Promise<void> {
    if (user.email === undefined || user.emailVerified === true || user.disabled === true) {
      return
    }
    if (await this.tokens.recentlyIssued('verify', user.email, MailIntervalMillis)) {
      return
    }
    const issued = await this.tokens.issue('verify', { email: user.email, userId: user.userId }, this.config.number(ConfigKeys.AuthVerifyDuration))
    this.mail({ kind: 'verify', to: user.email, url: this.link('verify', issued.token, request), token: issued.token, expiresAt: issued.expiresAt, user: this.recipient(user) })
  }

  /**
   * A new user (`open`: unverified, a verification mail; `invite`: with the token of an invitation, verified, the roles of the
   * invitation). The same answer whether or not the address or the user id exists; an existing one gets nothing.
   */
  async register(registration: Registration, request: Request): Promise<void> {
    const mode = this.registration
    if (mode === 'off') {
      throw MongocampError.notFound('registration is off')
    }
    this.checkPassword(registration.password)
    const email = normalizeEmail(registration.email)
    let invitation: AuthTokenDocument | undefined
    if (mode === 'invite') {
      invitation = registration.inviteToken !== undefined ? await this.tokens.consume('invite', registration.inviteToken) : undefined
      if (invitation === undefined || invitation.email !== email) {
        throw new MongocampError('the invitation is not valid (used, expired, or for another address)', 400, ErrorCodes.invalidAuthToken)
      }
    }
    const userId = (registration.userId ?? email).trim()
    if (userId === '') {
      throw MongocampError.badRequest('userId must not be empty')
    }
    const taken = await this.holder.findUserOption(userId) ?? await this.holder.findUserByEmailOption(email)
    if (taken !== undefined) {
      // nothing tells the caller that the address or the user exists, also not the time: the password is hashed as for a new user
      await hashPassword(registration.password)
      return
    }
    const user: UserInformation = {
      userId,
      password: registration.password,
      apiKey: null,
      roles: invitation?.roles ?? this.config.list(ConfigKeys.AuthRegistrationRoles),
      email,
      emailVerified: invitation !== undefined,
      ...(registration.displayName !== undefined && registration.displayName.trim() !== '' ? { displayName: registration.displayName.trim() } : {}),
    }
    let created: UserInformation
    try {
      created = await this.holder.addUser(user)
    }
    catch (error) {
      // a registration at the same time with the same address or id
      if (error instanceof MongocampError && (error.status === 409 || error.status === 400)) {
        return
      }
      throw error
    }
    this.events.publish('user:create', { user: created, createdUser: created })
    this.later(() => this.sendVerification(created, request))
  }

  /** Marks the address of the token as verified; 400 for a used, expired or unknown token. */
  async verifyEmail(token: string): Promise<void> {
    const used = await this.tokens.consume('verify', token)
    const user = used?.userId !== undefined ? await this.holder.findUserOption(used.userId) : undefined
    // the address of the user must still be the one the mail went to
    if (used === undefined || user === undefined || user.email !== used.email) {
      throw new MongocampError('the verification link is not valid (used, expired or unknown)', 400, ErrorCodes.invalidAuthToken)
    }
    await this.holder.updateProfile(user.userId, { set: { emailVerified: true }, unset: [] })
  }

  /** Sends the verification mail again (same answer for every address). */
  async requestVerification(email: string, request: Request): Promise<void> {
    const address = normalizeEmail(email)
    this.later(async () => {
      const user = await this.holder.findUserByEmailOption(address)
      if (user !== undefined) {
        await this.sendVerification(user, request)
      }
    })
  }

  /** Sends a reset link to a user with this address (same answer for every address). */
  async requestPasswordReset(email: string, request: Request): Promise<void> {
    const address = normalizeEmail(email)
    this.later(async () => {
      const user = await this.holder.findUserByEmailOption(address)
      if (user === undefined || user.disabled === true || user.email === undefined || await this.tokens.recentlyIssued('reset', user.email, MailIntervalMillis)) {
        return
      }
      const issued = await this.tokens.issue('reset', { email: user.email, userId: user.userId }, this.config.number(ConfigKeys.AuthResetDuration))
      this.mail({ kind: 'reset', to: user.email, url: this.link('reset', issued.token, request), token: issued.token, expiresAt: issued.expiresAt, user: this.recipient(user) })
    })
  }

  /** Sets the password of the token's user; every token and session of the user ends. The address counts as verified. */
  async resetPassword(token: string, password: string): Promise<void> {
    this.checkPassword(password)
    const used = await this.tokens.consume('reset', token)
    const user = used?.userId !== undefined ? await this.holder.findUserOption(used.userId) : undefined
    if (used === undefined || user === undefined || user.email !== used.email || user.disabled === true) {
      throw new MongocampError('the reset link is not valid (used, expired or unknown)', 400, ErrorCodes.invalidAuthToken)
    }
    await this.holder.updatePassword(user.userId, password)
    await this.holder.updateProfile(user.userId, { set: { emailVerified: true }, unset: [] })
    await this.auth.tokens.invalidateUserTokens(user.userId)
    await this.auth.revokeSessions(user.userId)
  }

  /**
   * 3.0.0 (plan 12 phase 25): a magic link with a 6-digit code to a user with this address (same answer for every address). The link and
   * the code are one token: whichever is used first ends both.
   */
  async requestMagicLink(email: string, request: Request): Promise<void> {
    const address = normalizeEmail(email)
    this.later(async () => {
      const user = await this.holder.findUserByEmailOption(address)
      if (user === undefined || user.disabled === true || user.email === undefined || await this.tokens.recentlyIssued('magic', user.email, MailIntervalMillis)) {
        return
      }
      const issued = await this.tokens.issue('magic', { email: user.email, userId: user.userId }, this.config.number(ConfigKeys.AuthPasswordlessDuration), { code: true })
      this.mail({ kind: 'magic', to: user.email, url: this.link('magic', issued.token, request), token: issued.token, ...(issued.code !== undefined ? { code: issued.code } : {}), expiresAt: issued.expiresAt, user: this.recipient(user) })
    })
  }

  /**
   * The user of a magic link (`token`) or of its code (`email` + `code`, at most `MaxCodeAttempts` tries); the address counts as
   * verified. 400 for a used, expired or unknown link or a wrong code.
   */
  async magicLogin(input: { token?: string | undefined, email?: string | undefined, code?: string | undefined }): Promise<UserInformation> {
    let used: AuthTokenDocument | undefined
    if (input.token !== undefined) {
      used = await this.tokens.consume('magic', input.token)
    }
    else if (input.email !== undefined && input.code !== undefined && /^\d{6}$/.test(input.code.trim())) {
      used = await this.tokens.consumeCode(normalizeEmail(input.email), input.code.trim(), MaxCodeAttempts)
    }
    else if (input.email === undefined || input.code === undefined) {
      throw MongocampError.badRequest('send token, or email and code')
    }
    const user = used?.userId !== undefined ? await this.holder.findUserOption(used.userId) : undefined
    if (used === undefined || user === undefined || user.email !== used.email) {
      throw new MongocampError('the login link or code is not valid (used, expired, unknown or wrong)', 400, ErrorCodes.invalidAuthToken)
    }
    if (user.disabled === true) {
      throw new MongocampError('the user is disabled', 401, ErrorCodes.userDisabled)
    }
    if (user.emailVerified !== true) {
      return this.holder.updateProfile(user.userId, { set: { emailVerified: true }, unset: [] })
    }
    return user
  }

  /** An invitation (administrators): a mail with a registration link for the address, the roles are given with it. */
  async invite(email: string, roles: string[], request: Request): Promise<void> {
    if (this.registration !== 'invite') {
      throw MongocampError.badRequest('invitations need AUTH_REGISTRATION=invite')
    }
    const address = normalizeEmail(email)
    const issued = await this.tokens.issue('invite', { email: address, roles }, this.config.number(ConfigKeys.AuthInviteDuration))
    this.mail({ kind: 'invite', to: address, url: this.link('invite', issued.token, request), token: issued.token, expiresAt: issued.expiresAt })
  }
}

/** 3.0.0: the unverified-address policy of a login (`AUTH_REQUIRE_VERIFIED_EMAIL`); users without an address are not affected. */
export function requireVerifiedEmail(config: ConfigStore, user: UserInformation): void {
  if (config.boolean(ConfigKeys.AuthRequireVerifiedEmail) && user.email !== undefined && user.emailVerified !== true) {
    throw new MongocampError('the e-mail address is not verified', 403, ErrorCodes.emailNotVerified)
  }
}
