import { WebhookSignature } from './webhook-signature.ts'

/** The secret khatm and `FakeAdmissionService` share. */
export const ADMISSION_SECRET = 'the-admission-secret'

/**
 * What the consumer's admission service does, checked the way it is meant to:
 * it refuses a request that isn't signed, and keeps what it was asked.
 */
export class FakeAdmissionService {
  /** Emails it admits. */
  readonly admitted = new Set<string>()
  /** Every email it was asked about, in order. */
  readonly asked: string[] = []
  /** `down` answers 503; `garbled` answers 200 with something that isn't an answer. */
  behaviour: 'working' | 'down' | 'garbled' = 'working'
  private readonly server: Deno.HttpServer

  constructor() {
    this.server = Deno.serve(
      { hostname: '127.0.0.1', port: 0, onListen: () => {} },
      async (request) => {
        const body = await request.text()
        const genuine = await new WebhookSignature(ADMISSION_SECRET)
          .accepts(request.headers, body, new Date())
        if (!genuine) return new Response(null, { status: 401 })

        const { email } = JSON.parse(body)
        this.asked.push(email)
        if (this.behaviour === 'down') {
          return new Response(null, { status: 503 })
        }
        if (this.behaviour === 'garbled') return new Response('maybe')
        return Response.json({ admitted: this.admitted.has(email) })
      },
    )
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.addr as Deno.NetAddr).port}/admit`
  }

  close(): Promise<void> {
    return this.server.shutdown()
  }
}
