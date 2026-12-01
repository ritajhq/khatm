import {
  landingApplication,
  type PlacedManifest,
  sanitizeSlot,
  SignUp,
  SignUpMode,
  SlotName,
} from '@khatm/spec'
import { z } from 'zod'

/**
 * What the hosted pages need to know, projected from the resolved manifest:
 * which sign-in methods to show and where a user may be sent back to. The
 * pages never see secrets or anything else in the manifest.
 */
export const PageConfig = z.object({
  /** The service's own name, shown on the pages; empty when branding has none. */
  name: z.string(),
  emailAndPassword: z.object({
    enabled: z.boolean(),
    requireVerification: z.boolean(),
  }),
  /** Whether the pages offer to create an account: `closed` has no sign-up page and no link to one. */
  signUp: SignUpMode,
  /** Sign in with a username as well as an email. */
  username: z.boolean(),
  /** Sign in with a one-time code sent to the email. */
  emailOtp: z.boolean(),
  /** Sign in with a link sent to the email. */
  magicLink: z.boolean(),
  /** Sign in with a passkey, and add one after signing in by code. */
  passkey: z.boolean(),
  /** Days a person who asks is kept signed in on their device; absent when nobody is asked. */
  rememberDays: z.number().int().positive().optional(),
  socialProviders: z.array(z.string()),
  /** Origins `return_to` may point at. */
  returnOrigins: z.array(z.string()),
  /** Where sign-in lands without a valid `return_to`. */
  landing: z.string().optional(),
  messages: z.record(z.string(), z.record(z.string(), z.string())),
  /** Sanitized slot markup per locale; the page picks a locale like it does for messages. */
  slots: z.record(z.string(), z.partialRecord(SlotName, z.string())),
})
export type PageConfig = z.infer<typeof PageConfig>

export function pageConfig(resolved: PlacedManifest): PageConfig {
  const { auth } = resolved
  const firstParty = auth.applications.filter((a) => a.kind === 'first-party')
  return {
    name: resolved.branding.name ?? '',
    emailAndPassword: {
      enabled: auth.emailAndPassword?.enabled ?? false,
      requireVerification: auth.emailAndPassword?.requireVerification ?? false,
    },
    signUp: SignUp.ModeOf(auth.signUp),
    username: auth.plugins.some((p) => p.kind === 'username'),
    emailOtp: auth.plugins.some((p) => p.kind === 'email-otp'),
    magicLink: auth.plugins.some((p) => p.kind === 'magic-link'),
    passkey: auth.plugins.some((p) => p.kind === 'passkey'),
    ...rememberDays(auth.sessionPolicy?.rememberedExpiresInSeconds),
    socialProviders: Object.keys(auth.socialProviders).sort(),
    returnOrigins: firstParty.map((a) => a.origin),
    landing: landingApplication(auth.applications)?.origin,
    messages: resolved.branding.messages,
    slots: sanitizedSlots(resolved.branding.slots ?? {}),
  }
}

/** Every slot through the sanitizer again: the manifest was checked, but this is what reaches the page. */
/** A remembered session's length in whole days, at least one; nothing when sessions are not remembered. */
function rememberDays(seconds: number | undefined): { rememberDays?: number } {
  if (seconds === undefined) return {}
  return { rememberDays: Math.max(1, Math.round(seconds / 86_400)) }
}

export function sanitizedSlots(
  slots: Readonly<Record<string, Partial<Record<SlotName, string>>>>,
): PageConfig['slots'] {
  return Object.fromEntries(
    Object.entries(slots).map(([locale, byName]) => [
      locale,
      Object.fromEntries(
        Object.entries(byName)
          .filter(([name, html]) =>
            SlotName.safeParse(name).success && typeof html === 'string'
          )
          .map(([name, html]) => [name, sanitizeSlot(html as string).html]),
      ),
    ]),
  )
}

/** Whether the pages have any way to sign in at all. */
export function hasSignInMethod(config: PageConfig): boolean {
  return config.emailAndPassword.enabled || config.emailOtp ||
    config.magicLink || config.socialProviders.length > 0
}

/** Whether the pages have a way to create an account, and say so. */
export function offersSignUp(config: PageConfig): boolean {
  return config.emailAndPassword.enabled && config.signUp === 'open'
}

/**
 * Where to send a user once signed in: the page that sent them here, when it
 * belongs to one of the service's own apps (anything else would make the
 * login page an open redirect), else the landing app, else this origin's root.
 */
export function safeReturnTo(
  returnTo: string | null | undefined,
  config: Pick<PageConfig, 'returnOrigins' | 'landing'>,
): string {
  const fallback = config.landing ?? '/'
  if (!returnTo || !URL.canParse(returnTo)) return fallback
  const url = new URL(returnTo)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return fallback
  return config.returnOrigins.includes(url.origin) ? url.href : fallback
}
