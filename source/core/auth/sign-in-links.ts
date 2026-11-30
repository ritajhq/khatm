import type { MagicLinkOptions } from 'better-auth/plugins'
import type { MailSlot } from './mail-slot.ts'
import type { SignUpGate } from './sign-up-gate.ts'

export type LinkSender = MagicLinkOptions['sendMagicLink']

/**
 * What `magic-link` calls to send a link: it checks the address may have one, then mails it. Better Auth calls it for
 * every request, whether or not the address has an account, so this is where an address that may not sign in here is
 * quietly dropped. It runs after the plugin has answered, for the reason `SignInCodes` does: asking the admission service
 * takes time, and waiting for it would show which addresses it was asked about.
 */
export class SignInLinks {
  constructor(
    private readonly mail: MailSlot,
    private readonly signUp: SignUpGate,
  ) {}

  sender(expiresInSeconds: number): LinkSender {
    return ({ email, url }, context) => {
      const request = context?.request
      const hasAccount = context?.context.internalAdapter
        .findUserByEmail(email.toLowerCase()).then((found) => found !== null)
      void (async () => {
        const known = await hasAccount?.catch(() => false) ?? false
        if (!await this.signUp.mayReceiveCode(email.toLowerCase(), known)) {
          return
        }
        await this.mail.sendLink(
          email.toLowerCase(),
          url,
          expiresInSeconds,
          request,
        )
      })()
      return Promise.resolve()
    }
  }
}
