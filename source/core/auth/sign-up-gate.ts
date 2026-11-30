import type { BetterAuthOptions } from 'better-auth'
import { SignUp, type SignUpSpec } from '@khatm/spec'

/** The admin plugin's endpoint: how an operator creates a user, as khatm's service user. */
const OPERATOR_CREATES_USER = '/admin/create-user'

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
 * What stays allowed in a closed instance is the operator's own creation
 * (`bootstrap` and the control API, through the admin plugin) and what
 * khatm does outside any request, such as making its service user at start.
 */
export class SignUpGate {
  private readonly closed: boolean

  constructor(spec: SignUpSpec | undefined) {
    this.closed = SignUp.ModeOf(spec) === 'closed'
  }

  emailAndPassword(options: EmailAndPassword): EmailAndPassword {
    if (!this.closed) return options
    return { ...options, disableSignUp: true }
  }

  socialProvider(
    options: SocialProvider,
  ): SocialProvider & { disableSignUp?: boolean } {
    if (!this.closed) return options
    return { ...options, disableSignUp: true }
  }

  /** `email-otp` creates a user for a code nobody asked a user for, unless it is told not to. */
  emailOtp<T extends { disableSignUp?: boolean }>(options: T): T {
    if (!this.closed) return options
    return { ...options, disableSignUp: true }
  }

  databaseHooks(): BetterAuthOptions['databaseHooks'] {
    if (!this.closed) return undefined
    return {
      user: {
        create: {
          before: (_user, context) => {
            if (!context) return Promise.resolve()
            if (context.path === OPERATOR_CREATES_USER) return Promise.resolve()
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
