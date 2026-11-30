import type { BetterAuthOptions } from 'better-auth'
import type { Mail, Mailer, MailKind } from './mail.ts'

/** How long the links in these emails work: Better Auth's own default for both. */
const LINK_EXPIRES_IN_SECONDS = 60 * 60

type EmailAndPassword = NonNullable<BetterAuthOptions['emailAndPassword']>
type EmailVerification = NonNullable<BetterAuthOptions['emailVerification']>
type Sender = { user: { email: string }; url: string }

export interface MailSlotOptions {
  /** The service's name from the branding. */
  readonly service?: string
  /** Whether signing in needs a verified email, which also sends one to an unverified person who tries. */
  readonly requireVerification: boolean
  /** Told when a mail wasn't sent; what it learns is the kind and the error, never the mail. */
  readonly onFailure: (kind: MailKind, error: unknown) => void
}

/**
 * Where Better Auth's mail callbacks go: the mailer the `mail` slot is filled
 * with. A send isn't awaited. These callbacks only run for an address that
 * has an account, so waiting for the mail service would tell whoever asks
 * which addresses do; the failure is reported through `onFailure` instead.
 */
export class MailSlot {
  constructor(
    private readonly mailer: Mailer,
    private readonly options: MailSlotOptions,
  ) {}

  emailVerification(): EmailVerification {
    return {
      sendVerificationEmail: (sender, request) =>
        this.dispatch('verify-email', sender, request),
      sendOnSignIn: this.options.requireVerification,
      autoSignInAfterVerification: this.options.requireVerification,
      expiresIn: LINK_EXPIRES_IN_SECONDS,
    }
  }

  /**
   * Sends a sign-in code. Never rejects: a refusal goes to `onFailure`, so the
   * caller can run it in the background without a failure going unhandled.
   */
  async sendCode(
    email: string,
    code: string,
    expiresInSeconds: number,
    request: Request | undefined,
  ): Promise<void> {
    const mail: Mail = {
      kind: 'sign-in-code',
      to: email,
      code,
      expiresInSeconds,
      locale: MailSlot.localeOf(request),
      service: this.options.service,
    }
    await this.mailer.send(mail).catch((error) =>
      this.options.onFailure(mail.kind, error)
    )
  }

  /** Sends a sign-in link, the way `sendCode` sends a code: it never rejects. */
  async sendLink(
    email: string,
    url: string,
    expiresInSeconds: number,
    request: Request | undefined,
  ): Promise<void> {
    const mail: Mail = {
      kind: 'sign-in-link',
      to: email,
      url,
      expiresInSeconds,
      locale: MailSlot.localeOf(request),
      service: this.options.service,
    }
    await this.mailer.send(mail).catch((error) =>
      this.options.onFailure(mail.kind, error)
    )
  }

  emailAndPassword(options: EmailAndPassword): EmailAndPassword {
    return {
      ...options,
      sendResetPassword: (sender, request) =>
        this.dispatch('reset-password', sender, request),
      resetPasswordTokenExpiresIn: LINK_EXPIRES_IN_SECONDS,
    }
  }

  private dispatch(
    kind: MailKind,
    sender: Sender,
    request: Request | undefined,
  ): Promise<void> {
    const mail: Mail = {
      kind,
      to: sender.user.email,
      url: sender.url,
      expiresInSeconds: LINK_EXPIRES_IN_SECONDS,
      locale: MailSlot.localeOf(request),
      service: this.options.service,
    }
    this.mailer.send(mail).catch((error) => this.options.onFailure(kind, error))
    return Promise.resolve()
  }

  /** The first language the request asked for: `it-IT,it;q=0.9,en;q=0.8` is `it-IT`. */
  private static localeOf(request: Request | undefined): string | undefined {
    const asked = request?.headers.get('accept-language')?.split(',')[0]
      ?.split(';')[0]?.trim()
    return asked === undefined || asked === '' || asked === '*'
      ? undefined
      : asked
  }
}
