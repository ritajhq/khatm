import type { BetterAuthPlugin } from 'better-auth'
import {
  admin,
  emailOTP,
  type EmailOTPOptions,
  jwt,
  magicLink,
  type MagicLinkOptions,
  twoFactor,
  username,
} from 'better-auth/plugins'
import { oauthProvider } from '@better-auth/oauth-provider'
import { passkey } from '@better-auth/passkey'
import { ClientSecretHash } from './client-secret.ts'
import type { MailSlot } from './mail-slot.ts'
import { SignInCodes } from './sign-in-codes.ts'
import { SignInLinks } from './sign-in-links.ts'
import type { SignUpGate } from './sign-up-gate.ts'

/** What a plugin that needs more than its options is given: the capabilities and the sign-up rule. */
export interface PluginContext {
  /** Where mail goes, when a capability fills the `mail` slot. */
  readonly mail?: MailSlot
  readonly signUp: SignUpGate
  /** The service's name from the branding, for what shows it (an authenticator app lists accounts by it). */
  readonly service?: string
}

type Factory = (
  options: Record<string, unknown>,
  context: PluginContext,
) => BetterAuthPlugin

/** How long an emailed code or link works unless the manifest says. Better Auth's own default. */
const EMAIL_OTP_EXPIRES_IN_SECONDS = 300
const MAGIC_LINK_EXPIRES_IN_SECONDS = 300

/**
 * What `email-otp` would also serve: verifying an address by code, resetting a
 * password by code, changing an email by code. khatm signs in by code and
 * does nothing else with it, so these are switched off.
 */
export const EMAIL_OTP_UNUSED_PATHS: readonly string[] = [
  '/email-otp/verify-email',
  '/email-otp/check-verification-otp',
  '/email-otp/request-password-reset',
  '/forget-password/email-otp',
  '/email-otp/reset-password',
  '/email-otp/request-email-change',
  '/email-otp/change-email',
]

/**
 * How each registry plugin kind becomes a real Better Auth plugin. The
 * registry (`@khatm/registry`) holds what an operator may write for it;
 * this holds what it takes to build it, so `better-auth` is only imported
 * here.
 */
const FACTORIES: Readonly<Record<string, Factory>> = {
  username: (options) => username(options),
  'email-otp': (options, context) => {
    if (context.mail === undefined) throw new PluginNeedsMailError('email-otp')
    const expiresIn = Number(
      options.expiresInSeconds ?? EMAIL_OTP_EXPIRES_IN_SECONDS,
    )
    const emailOtpOptions: EmailOTPOptions = {
      otpLength: options.otpLength as number | undefined,
      expiresIn,
      allowedAttempts: options.allowedAttempts as number | undefined,
      rateLimit: options.rateLimit as
        | { window: number; max: number }
        | undefined,
      // A stolen database must not hold codes that still work.
      storeOTP: 'hashed',
      sendVerificationOTP: new SignInCodes(context.mail, context.signUp)
        .sender(expiresIn),
    }
    return emailOTP(context.signUp.emailOtp(emailOtpOptions))
  },
  'magic-link': (options, context) => {
    if (context.mail === undefined) throw new PluginNeedsMailError('magic-link')
    const expiresIn = Number(
      options.expiresInSeconds ?? MAGIC_LINK_EXPIRES_IN_SECONDS,
    )
    const magicLinkOptions: MagicLinkOptions = {
      expiresIn,
      rateLimit: options.rateLimit as
        | { window: number; max: number }
        | undefined,
      // A stolen database must not hold links that still work.
      storeToken: 'hashed',
      sendMagicLink: new SignInLinks(context.mail, context.signUp)
        .sender(expiresIn),
    }
    return magicLink(context.signUp.magicLink(magicLinkOptions))
  },
  'two-factor': (options, context) =>
    twoFactor({
      issuer: (options.issuer as string | undefined) ?? context.service ??
        'khatm',
      // A second factor that can be skipped by someone with no password is not one.
      allowPasswordless: false,
      skipVerificationOnEnable: false,
    }),
  // Bound to the sign-in's own host, which Better Auth takes from baseURL: the hosted pages there are what ask for it.
  passkey: (_options, context) =>
    passkey({ rpName: context.service ?? 'khatm' }) as unknown as BetterAuthPlugin,
  admin: (options) => admin(options),
  jwt: (options) => jwt(options),
  'oauth-provider': (options) =>
    oauthProvider({
      ...(options as unknown as Parameters<typeof oauthProvider>[0]),
      storeClientSecret: new ClientSecretHash(),
    }) as unknown as BetterAuthPlugin,
}

export class UnknownPluginError extends Error {
  constructor(readonly kind: string) {
    super(`No factory for plugin "${kind}"`)
  }
}

export class PluginNeedsMailError extends Error {
  constructor(readonly kind: string) {
    super(`Plugin "${kind}" sends mail, and no capability fills the mail slot`)
  }
}

export function buildPlugin(
  kind: string,
  options: Record<string, unknown>,
  context: PluginContext,
): BetterAuthPlugin {
  const factory = FACTORIES[kind]
  if (factory === undefined) throw new UnknownPluginError(kind)
  return factory(options, context)
}
