import { WebhookSignature } from './webhook-signature.ts'

/**
 * Who may register. Where the answer comes from (a service of the consumer's)
 * is each subclass's business; khatm only asks about an email.
 */
export abstract class Admission {
  /** Whether this email may register. Never throws: not being able to tell is no. */
  abstract admits(email: string): Promise<boolean>
}

export interface AdmissionWebhookOptions {
  readonly url: string
  readonly secret: string
  /** How long to wait for the answer. */
  readonly timeoutMs?: number
  readonly fetch?: typeof fetch
  readonly now?: () => Date
}

const DEFAULT_TIMEOUT_MS = 5_000

/**
 * Asks a service the consumer runs: posts `{ "email": … }`, signed like a mail
 * webhook, and admits only on a 2xx with `{ "admitted": true }`. Anything else
 * is no: another status, another answer, no answer, a refused connection. A
 * consumer that is down admits nobody new, and people who already have an
 * account are never asked about.
 */
export class WebhookAdmission extends Admission {
  private readonly signature: WebhookSignature
  private readonly timeoutMs: number
  private readonly fetcher: typeof fetch
  private readonly now: () => Date

  constructor(private readonly options: AdmissionWebhookOptions) {
    super()
    this.signature = new WebhookSignature(options.secret)
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.fetcher = options.fetch ?? fetch
    this.now = options.now ?? (() => new Date())
  }

  async admits(email: string): Promise<boolean> {
    try {
      const body = JSON.stringify({ email })
      const response = await this.fetcher(this.options.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...await this.signature.headers(body, this.now()),
        },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      if (!response.ok) {
        await response.body?.cancel()
        return false
      }
      const answer = await response.json()
      return answer?.admitted === true
    } catch {
      return false
    }
  }
}
