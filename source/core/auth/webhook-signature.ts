const TIMESTAMP_HEADER = 'x-khatm-timestamp'
const SIGNATURE_HEADER = 'x-khatm-signature'
const SIGNATURE_PREFIX = 'sha256='
/** How far a request's timestamp may be from the receiver's clock. */
const TOLERANCE_SECONDS = 5 * 60

/**
 * How khatm signs a request to a consumer's service, and how that service
 * checks it: an HMAC-SHA256 of `<timestamp>.<body>` under a shared secret,
 * the timestamp in Unix seconds. Covering the timestamp is what stops a
 * captured request from being replayed later.
 */
export class WebhookSignature {
  static readonly TIMESTAMP_HEADER = TIMESTAMP_HEADER
  static readonly SIGNATURE_HEADER = SIGNATURE_HEADER
  static readonly TOLERANCE_SECONDS = TOLERANCE_SECONDS

  constructor(private readonly secret: string) {}

  /** The two headers a request with this `body`, sent at `now`, carries. */
  async headers(body: string, now: Date): Promise<Record<string, string>> {
    const timestamp = Math.floor(now.getTime() / 1000)
    return {
      [TIMESTAMP_HEADER]: String(timestamp),
      [SIGNATURE_HEADER]: await this.sign(timestamp, body),
    }
  }

  /** Whether `headers` sign `body` under this secret, and were made within the tolerance of `now`. */
  async accepts(
    headers: Headers,
    body: string,
    now: Date,
  ): Promise<boolean> {
    const timestamp = Number(headers.get(TIMESTAMP_HEADER))
    const signature = headers.get(SIGNATURE_HEADER)
    if (!Number.isInteger(timestamp) || signature === null) return false

    const age = Math.abs(now.getTime() / 1000 - timestamp)
    if (age > TOLERANCE_SECONDS) return false

    return WebhookSignature.sameText(
      signature,
      await this.sign(timestamp, body),
    )
  }

  private async sign(timestamp: number, body: string): Promise<string> {
    const encoder = new TextEncoder()
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(this.secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const mac = new Uint8Array(
      await crypto.subtle.sign(
        'HMAC',
        key,
        encoder.encode(`${timestamp}.${body}`),
      ),
    )
    return SIGNATURE_PREFIX +
      Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join('')
  }

  /** Compares without stopping at the first difference. */
  private static sameText(a: string, b: string): boolean {
    if (a.length !== b.length) return false
    let difference = 0
    for (let index = 0; index < a.length; index++) {
      difference |= a.charCodeAt(index) ^ b.charCodeAt(index)
    }
    return difference === 0
  }
}
