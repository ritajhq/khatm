import type { EmailOTPOptions } from 'better-auth/plugins'
import type { MailSlot } from './mail-slot.ts'
import type { SignUpGate } from './sign-up-gate.ts'

export type CodeSender = EmailOTPOptions['sendVerificationOTP']

/**
 * What `email-otp` calls to send a code: it checks the address may have one,
 * then mails it. The plugin only ever signs people in here (its other uses are
 * turned off), so a code asked for any other purpose is dropped.
 *
 * The whole thing runs after the plugin has answered. Asking the admission
 * service takes time, and waiting for it would show, in how long a request
 * takes, which addresses it was asked about.
 */
export class SignInCodes {
  constructor(
    private readonly mail: MailSlot,
    private readonly signUp: SignUpGate,
  ) {}

  sender(expiresInSeconds: number): CodeSender {
    return ({ email, otp, type }, context) => {
      if (type === 'sign-in') {
        const request = context?.request
        const hasAccount = context?.context.internalAdapter
          .findUserByEmail(email).then((found) => found !== null)
        void (async () => {
          const known = await hasAccount?.catch(() => false) ?? false
          if (!await this.signUp.mayReceiveCode(email, known)) return
          await this.mail.sendCode(email, otp, expiresInSeconds, request)
        })()
      }
      return Promise.resolve()
    }
  }
}
