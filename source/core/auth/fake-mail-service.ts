import type { Mail } from './mail.ts'
import { WebhookSignature } from './webhook-signature.ts'

/** The secret khatm and `FakeMailService` share. */
export const SHARED = 'the-shared-secret'

/** What the consumer's mail service receives, checked the way it is meant to. */
export class FakeMailService {
  readonly received: (Mail & { id: string })[] = []
  readonly refused: string[] = []
  status = 204
  private readonly server: Deno.HttpServer
  private waiting: (() => void)[] = []

  constructor() {
    this.server = Deno.serve(
      { hostname: '127.0.0.1', port: 0, onListen: () => {} },
      async (request) => {
        const body = await request.text()
        const genuine = await new WebhookSignature(SHARED)
          .accepts(request.headers, body, new Date())
        if (!genuine) {
          this.refused.push(body)
          return new Response(null, { status: 401 })
        }
        this.received.push(JSON.parse(body))
        this.waiting.splice(0).forEach((wake) => wake())
        return new Response(null, { status: this.status })
      },
    )
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.addr as Deno.NetAddr).port}/send`
  }

  /** The mail that arrives next, or the one that already has, past `seen`. */
  async next(seen = 0): Promise<Mail & { id: string }> {
    const deadline = Date.now() + 2_000
    while (this.received.length <= seen) {
      if (Date.now() > deadline) throw new Error('No mail arrived')
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve)
        setTimeout(resolve, 50)
      })
    }
    return this.received[seen]
  }

  close(): Promise<void> {
    return this.server.shutdown()
  }
}
