import { betterAuth, type BetterAuthOptions } from 'better-auth'
import type { PlacedManifest } from '@khatm/spec'
import { Capabilities } from './capabilities.ts'
import { openDatabase } from './database.ts'
import { MailSlot } from './mail-slot.ts'
import { SendCooldown } from './send-cooldown.ts'
import {
  buildPlugin,
  EMAIL_OTP_UNUSED_PATHS,
  type PluginContext,
} from './plugins.ts'
import { Remembering } from './remembering.ts'
import { processSecrets, resolveSecret, type SecretSource } from './secrets.ts'
import { SignUpGate } from './sign-up-gate.ts'

/** How long before the same address may be sent another sign-in code or link. The hosted page waits as long before offering one. */
const CODE_COOLDOWN_SECONDS = 30

export type Auth = ReturnType<typeof betterAuth<BetterAuthOptions>>

export interface CreatedAuth {
  readonly auth: Auth
  /** Releases the database connection. */
  close(): Promise<void>
}

/**
 * Builds the `betterAuth()` instance a resolved manifest describes. Nothing
 * reaches it that isn't in the manifest: trusted origins, cookie domain and
 * derived plugins all arrive through `resolved.derived`.
 */
export function createAuth(
  resolved: PlacedManifest,
  source: SecretSource = processSecrets,
  options: { quiet?: boolean } = {},
): CreatedAuth {
  const spec = resolved.auth
  const { mailer, admission } = new Capabilities(spec.hooks, source)
  const mail = mailer === undefined ? undefined : new MailSlot(mailer, {
    service: resolved.branding.name,
    requireVerification: spec.emailAndPassword?.requireVerification ?? false,
    onFailure: (kind, error) => {
      if (!options.quiet) console.error(`mail.failed kind=${kind}`, error)
    },
  })

  // The first entry signs; the rest only verify, so the newest goes first.
  const secrets = [...spec.secrets]
    .sort((a, b) => b.version - a.version)
    .map((secret) => ({
      version: secret.version,
      value: resolveSecret(secret.value, source),
    }))

  const signUp = new SignUpGate(spec.signUp, admission)

  const socialProviders = Object.fromEntries(
    Object.entries(spec.socialProviders).map(([id, credentials]) => [
      id,
      signUp.socialProvider({
        clientId: resolveSecret(credentials.clientId, source),
        clientSecret: resolveSecret(credentials.clientSecret, source),
      }),
    ]),
  )

  const derivedPlugins = Object.keys(resolved.derived)
    .filter((path) => path.startsWith('plugins.'))
    .sort()
    .map((path) =>
      resolved.derived[path].value as {
        kind: string
        options: Record<string, unknown>
      }
    )

  const trustedOrigins = resolved.derived['trustedOrigins']?.value as
    | string[]
    | undefined
  const derivedPaths = resolved.derived['disabledPaths']?.value as
    | string[]
    | undefined
  const usesEmailOtp = spec.plugins.some((plugin) =>
    plugin.kind === 'email-otp'
  )
  const sendsSignInMail = spec.plugins.some((plugin) =>
    plugin.kind === 'email-otp' || plugin.kind === 'magic-link'
  )
  const disabledPaths = derivedPaths === undefined && !usesEmailOtp
    ? undefined
    : [...(derivedPaths ?? []), ...(usesEmailOtp ? EMAIL_OTP_UNUSED_PATHS : [])]
  const context: PluginContext = {
    mail,
    signUp,
    service: resolved.branding.name,
  }
  const crossSubDomainCookies = resolved
    .derived['advanced.crossSubDomainCookies']?.value as
      | { enabled: boolean; domain: string }
      | undefined
  const cookiePrefix = resolved.derived['advanced.cookiePrefix']?.value as
    | string
    | undefined

  const policy = spec.sessionPolicy
  const remembering = policy?.rememberedExpiresInSeconds === undefined
    ? undefined
    : new Remembering(policy.expiresInSeconds!)
  const userHooks = signUp.databaseHooks()
  const databaseHooks = remembering === undefined ? userHooks : {
    ...userHooks,
    session: remembering.sessionHooks(),
  }

  const withMail = (
    options: NonNullable<BetterAuthOptions['emailAndPassword']>,
  ) => mail === undefined ? options : mail.emailAndPassword(options)

  const database = openDatabase(
    spec.database,
    resolveSecret(spec.database.url, source),
  )

  const config: BetterAuthOptions = {
    baseURL: spec.baseURL,
    secrets,
    database: database.database as never,
    trustedOrigins,
    disabledPaths,
    emailAndPassword: spec.emailAndPassword === undefined
      ? undefined
      : signUp.emailAndPassword(withMail({
        enabled: spec.emailAndPassword.enabled,
        requireEmailVerification: spec.emailAndPassword.requireVerification,
      })),
    emailVerification: mail?.emailVerification(),
    databaseHooks,
    socialProviders,
    plugins: [
      ...spec.plugins.map((plugin) =>
        buildPlugin(plugin.kind, plugin.options, context)
      ),
      ...derivedPlugins.map((plugin) =>
        buildPlugin(plugin.kind, plugin.options, context)
      ),
      ...(sendsSignInMail
        ? [new SendCooldown(CODE_COOLDOWN_SECONDS).plugin()]
        : []),
      ...(remembering === undefined ? [] : [remembering.plugin()]),
    ],
    // A remembered session is the longest one; the others are cut short where they are made (Remembering).
    session: policy === undefined ? undefined : {
      expiresIn: policy.rememberedExpiresInSeconds ?? policy.expiresInSeconds,
      freshAge: policy.freshAgeSeconds,
    },
    advanced: crossSubDomainCookies === undefined && cookiePrefix === undefined
      ? undefined
      : { crossSubDomainCookies, cookiePrefix },
    logger: options.quiet ? { disabled: true } : undefined,
  }

  return { auth: betterAuth(config), close: () => database.close() }
}
