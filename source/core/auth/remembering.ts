import { createAuthMiddleware } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import type { BetterAuthOptions, BetterAuthPlugin } from 'better-auth'

/** What the hosted pages send with a sign-in when the person asked to be kept signed in on this device. */
export const REMEMBER_HEADER = 'x-khatm-remember'

type SessionHooks = NonNullable<
  NonNullable<BetterAuthOptions['databaseHooks']>['session']
>

interface Asked {
  headers?: Headers
}

/**
 * Keeps a person signed in on a device they asked to be remembered on, and
 * only there. Better Auth lasts every session as long as the longest one and
 * renews it as it is used; a session nobody asked to keep is cut to the short
 * length here, gets a cookie that ends with the browser, and carries Better
 * Auth's own "don't remember" mark, which stops it being renewed. So a
 * forgotten session ends `forgetfulSeconds` after sign-in at the latest.
 *
 * The ask is the person's to make, whatever they sign in with: a code, a link,
 * a password, a passkey. A request that comes with no headers (the server
 * making a session for itself) is left as Better Auth makes it.
 */
export class Remembering {
  constructor(
    private readonly forgetfulSeconds: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Cuts a session nobody asked to keep to the short length, when it is made. */
  sessionHooks(): SessionHooks {
    return {
      create: {
        before: (session, context) => {
          if (!context?.headers || Remembering.asked(context)) {
            return Promise.resolve()
          }
          const expiresAt = new Date(this.now() + this.forgetfulSeconds * 1000)
          return Promise.resolve({ data: { ...session, expiresAt } })
        },
      },
    }
  }

  /** Gives a session nobody asked to keep a cookie that ends with the browser and is never renewed. */
  plugin(): BetterAuthPlugin {
    return {
      id: 'khatm-remembering',
      hooks: {
        after: [{
          matcher: () => true,
          handler: createAuthMiddleware(async (context) => {
            const made = context.context.newSession
            if (!made || !context.headers || Remembering.asked(context)) return
            await setSessionCookie(context, made, true)
          }),
        }],
      },
    }
  }

  private static asked(context: Asked): boolean {
    return context.headers?.get(REMEMBER_HEADER) === 'true'
  }
}
