import { APIError, createAuthMiddleware } from 'better-auth/api'
import type { BetterAuthPlugin } from 'better-auth'

const SEND_CODE_PATH = '/email-otp/send-verification-otp'
/** More addresses than this in one cooldown and the oldest are forgotten early. */
const MOST_ADDRESSES_REMEMBERED = 100_000

/**
 * One code per address per cooldown, so asking for codes can't be used to
 * flood an inbox. It counts every request for an address, whether or not that
 * address can sign in here, so a refusal doesn't tell which can. It sits in
 * front of Better Auth because Better Auth makes a new code for every request,
 * which would silently kill the one already in the person's inbox.
 *
 * Per worker, and in memory: a restart or a second worker during a swap forgets,
 * which only means one more code is allowed.
 */
export class SendCooldown {
  private readonly lastAsked = new Map<string, number>()

  constructor(
    private readonly seconds: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records the request and says whether it may go on. */
  allow(email: string): boolean {
    const now = this.now()
    const asked = this.lastAsked.get(email)
    if (asked !== undefined && now - asked < this.seconds * 1000) return false

    this.forgetExpired(now)
    this.lastAsked.set(email, now)
    return true
  }

  plugin(): BetterAuthPlugin {
    return {
      id: 'khatm-code-cooldown',
      hooks: {
        before: [{
          matcher: (context) => context.path === SEND_CODE_PATH,
          handler: createAuthMiddleware((context) => {
            const body = context.body as { email?: unknown; type?: unknown }
            if (body?.type !== 'sign-in' || typeof body.email !== 'string') {
              return Promise.resolve()
            }
            if (this.allow(body.email.trim().toLowerCase())) {
              return Promise.resolve()
            }
            throw new APIError('TOO_MANY_REQUESTS', {
              message:
                'A code was sent a moment ago. Wait before asking again.',
              code: 'CODE_COOLDOWN',
            })
          }),
        }],
      },
    }
  }

  private forgetExpired(now: number): void {
    if (this.lastAsked.size < MOST_ADDRESSES_REMEMBERED) return
    for (const [email, asked] of this.lastAsked) {
      if (now - asked >= this.seconds * 1000) this.lastAsked.delete(email)
    }
    for (const email of this.lastAsked.keys()) {
      if (this.lastAsked.size < MOST_ADDRESSES_REMEMBERED) break
      this.lastAsked.delete(email)
    }
  }
}
