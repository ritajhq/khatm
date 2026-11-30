import { type Mail, Mailer, MailNotSentError } from './mail.ts'
import { WebhookSignature } from './webhook-signature.ts'

export interface WebhookOptions {
  readonly url: string
  readonly secret: string
  /** How long to wait for the consumer's answer. */
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
  readonly now?: () => Date
}

const DEFAULT_TIMEOUT_MS = 5_000

/**
 * Mail through a service the consumer runs. khatm doesn't render or send the
 * email: it posts what is needed to write one, signed, and the service's own
 * wording, languages and provider take it from there. Any 2xx means accepted.
 * There are no retries: a code is cheap to ask for again and a late one is
 * worse than none.
 */
export class WebhookMailer extends Mailer {
  private readonly signature: WebhookSignature
  private readonly timeoutMs: number
  private readonly fetcher: typeof fetch
  private readonly now: () => Date

  constructor(private readonly options: WebhookOptions) {
    super()
    this.signature = new WebhookSignature(options.secret)
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.fetcher = options.fetch ?? fetch
    this.now = options.now ?? (() => new Date())
  }

  async send(mail: Mail): Promise<void> {
    const body = JSON.stringify({
      id: crypto.randomUUID(),
      kind: mail.kind,
      to: mail.to,
      url: mail.url,
      code: mail.code,
      expiresInSeconds: mail.expiresInSeconds,
      locale: mail.locale,
      service: mail.service,
    })
    const response = await this.fetcher(this.options.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...await this.signature.headers(body, this.now()),
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs),
    }).catch((error) => {
      throw new MailNotSentError('The mail service did not answer', {
        cause: error,
      })
    })
    // Read to the end so the connection is released.
    await response.body?.cancel()
    if (!response.ok) {
      throw new MailNotSentError(
        `The mail service answered ${response.status}`,
      )
    }
  }
}
