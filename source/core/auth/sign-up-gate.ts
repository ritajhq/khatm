import type { BetterAuthOptions } from 'better-auth'
import { SignUp, type SignUpMode, type SignUpSpec } from '@khatm/spec'
import type { Admission } from './admission.ts'

/** The admin plugin's endpoint: how an operator creates a user, as khatm's service user. */
const OPERATOR_CREATES_USER = '/admin/create-user'
/** Where a user is created once the person has shown they own the address: a code entered, or a link followed. */
const PROVES_THE_ADDRESS = ['/sign-in/email-otp', '/magic-link/verify']

type EmailAndPassword = NonNullable<BetterAuthOptions['emailAndPassword']>
type SocialProvider = { clientId: string; clientSecret: string }

/**
 * Who may create an account, as Better Auth is told it. Open adds nothing, so
 * an instance whose manifest says nothing about sign-up is built exactly as
 * before. Closed turns sign-up off where Better Auth has a switch for it, and
 * refuses at user creation for what the switches miss: Better Auth 1.7.6's
 * `disableSignUp` is not read when a provider's ID token is posted to
 * `/sign-in/social`, which creates the user all the same.
 *
 * Admitted is closed with one way in. A password or a social account doesn't
 * prove the person owns the address, so someone could register an address
 * before its owner and claim the record behind it. A code does, so the code
 * sign-in is the one path that creates a user, and only for an address the
 * admission service says may register, asked both before the code is sent (so
 * khatm doesn't mail codes to strangers) and where the user is created.
 *
 * What stays allowed in either is the operator's own creation (`bootstrap` and
 * the control API, through the admin plugin) and what khatm does outside any
 * request, such as making its service user at start.
 */
export class SignUpGate {
  private readonly mode: SignUpMode

  constructor(
    spec: SignUpSpec | undefined,
    private readonly admission?: Admission,
  ) {
    this.mode = SignUp.ModeOf(spec)
  }

  emailAndPassword(options: EmailAndPassword): EmailAndPassword {
    if (this.mode === 'open') return options
    return { ...options, disableSignUp: true }
  }

  socialProvider(
    options: SocialProvider,
  ): SocialProvider & { disableSignUp?: boolean } {
    if (this.mode === 'open') return options
    return { ...options, disableSignUp: true }
  }

  /** `email-otp` creates a user for a code nobody asked a user for, unless it is told not to. */
  emailOtp<T extends { disableSignUp?: boolean }>(options: T): T {
    if (this.mode !== 'closed') return options
    return { ...options, disableSignUp: true }
  }

  /** `magic-link` creates a user for a link nobody asked a user for, unless it is told not to. */
  magicLink<T extends { disableSignUp?: boolean }>(options: T): T {
    if (this.mode !== 'closed') return options
    return { ...options, disableSignUp: true }
  }

  /**
   * Whether a sign-in code or link may go to this address: always where sign-up is
   * open, only to a person who has an account where it is closed, and also to
   * an address the admission service admits where it is `admitted`.
   */
  async mayReceiveCode(email: string, hasAccount: boolean): Promise<boolean> {
    if (this.mode === 'open' || hasAccount) return true
    if (this.mode === 'closed') return false
    return await this.admission?.admits(email) ?? false
  }

  databaseHooks(): BetterAuthOptions['databaseHooks'] {
    if (this.mode === 'open') return undefined
    return {
      user: {
        create: {
          before: async (user, context) => {
            if (!context) return
            if (context.path === OPERATOR_CREATES_USER) return
            if (
              this.mode === 'admitted' &&
              PROVES_THE_ADDRESS.includes(context.path ?? '') &&
              await this.admission?.admits(user.email)
            ) return
            throw context.error('FORBIDDEN', {
              message: 'Sign-up is closed',
              code: 'SIGN_UP_CLOSED',
            })
          },
        },
      },
    }
  }
}
