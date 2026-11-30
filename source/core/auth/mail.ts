/** What an email is for. The consumer's mail service and khatm's own templates both go by it. */
export type MailKind =
  | 'verify-email'
  | 'reset-password'
  | 'sign-in-code'
  | 'sign-in-link'

/** One email khatm needs sent: who, why, and the link to follow or code to enter. */
export interface Mail {
  readonly kind: MailKind
  readonly to: string
  /** The link, for the kinds that carry one. */
  readonly url?: string
  /** The one-time code, for the kinds that carry one. */
  readonly code?: string
  readonly expiresInSeconds: number
  /** The language the person's browser asked for, such as `it`; absent when it said nothing. */
  readonly locale?: string
  /** The service's name from the branding, so the email can say who it is from. */
  readonly service?: string
}

/**
 * The thing that gets an email out. Where it goes (a consumer's service, an
 * SMTP server) is each subclass's business; khatm only hands it a `Mail`.
 */
export abstract class Mailer {
  /** Resolves once the mail is accepted; throws `MailNotSentError` when it isn't. */
  abstract send(mail: Mail): Promise<void>
}

/**
 * A mail that wasn't accepted. The message says what went wrong without
 * repeating the mail: the link in it is a credential, and nothing logs it.
 */
export class MailNotSentError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'MailNotSentError'
  }
}
