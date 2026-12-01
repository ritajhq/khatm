import { z } from 'zod'
import type { PluginDefinition } from './plugin-definition.ts'

/** Fields Better Auth puts on every user. */
export const CORE_USER_FIELDS: readonly string[] = [
  'id',
  'name',
  'email',
  'emailVerified',
  'image',
  'createdAt',
  'updatedAt',
]

/** Better Auth's `username` plugin: sign-in by username as well as email. */
export const username: PluginDefinition = {
  kind: 'username',
  options: z.object({
    minUsernameLength: z.number().int().positive().optional(),
    maxUsernameLength: z.number().int().positive().optional(),
  }).strict(),
  userFields: ['username', 'displayUsername'],
  authorable: true,
}

/**
 * Better Auth's `admin` plugin. khatm always derives it, since identity
 * administration runs through it, and it adds the `role` column.
 * Authorization stays with idhn: nothing in khatm checks the role.
 */
export const admin: PluginDefinition = {
  kind: 'admin',
  options: z.object({}).strict(),
  userFields: ['role', 'banned', 'banReason', 'banExpires'],
  authorable: false,
}

/**
 * Better Auth's `jwt` plugin: the keys OAuth tokens are signed with, and the
 * JWKS endpoint clients verify them against. Derived whenever an OAuth
 * application is declared.
 */
export const jwt: PluginDefinition = {
  kind: 'jwt',
  options: z.object({}).strict(),
  userFields: [],
  authorable: false,
}

/** The scopes khatm's OAuth provider serves; an OAuth application may ask for these only. */
export const OAUTH_SCOPES: readonly string[] = [
  'openid',
  'profile',
  'email',
  'offline_access',
]

/**
 * `@better-auth/oauth-provider`: khatm as an OAuth 2.1 / OpenID Connect
 * provider, so other services can offer "Login with …". Derived whenever an
 * OAuth application is declared; its clients come from those applications.
 */
export const oauthProvider: PluginDefinition = {
  kind: 'oauth-provider',
  options: z.object({
    loginPage: z.string(),
    consentPage: z.string(),
    scopes: z.array(z.string()),
  }).strict(),
  userFields: [],
  authorable: false,
}

/**
 * Better Auth's `email-otp` plugin: sign in with a one-time code sent to the
 * person's email. What would weaken it is not authorable: codes are stored
 * hashed, and who may register comes from `auth.signUp`. khatm uses it for
 * signing in only, so the plugin's other uses (verifying an address, resetting
 * a password, changing an email by code) are turned off.
 */
export const emailOtp: PluginDefinition = {
  kind: 'email-otp',
  options: z.object({
    /** Digits in a code. */
    otpLength: z.number().int().min(4).max(10).optional(),
    /** How long a code works. */
    expiresInSeconds: z.number().int().min(60).max(3600).optional(),
    /** Wrong codes before the code dies. */
    allowedAttempts: z.number().int().min(1).max(10).optional(),
    rateLimit: z.object({
      window: z.number().int().positive(),
      max: z.number().int().positive(),
    }).strict().optional(),
  }).strict(),
  userFields: [],
  authorable: true,
  requires: ['mail'],
}

/**
 * Better Auth's `magic-link` plugin: sign in with a link emailed to the person. Like `email-otp`, what would weaken it
 * isn't authorable: the token is stored hashed and who may register comes from `auth.signUp`. The link is a GET, so a
 * mail program that opens links to check them (some do) spends it before the person can: a code doesn't have that problem.
 */
export const magicLink: PluginDefinition = {
  kind: 'magic-link',
  options: z.object({
    /** How long a link works. */
    expiresInSeconds: z.number().int().min(60).max(3600).optional(),
    rateLimit: z.object({
      window: z.number().int().positive(),
      max: z.number().int().positive(),
    }).strict().optional(),
  }).strict(),
  userFields: [],
  authorable: true,
  requires: ['mail'],
}

/**
 * Better Auth's `two-factor` plugin: after a password, a code from the person's authenticator app (or a backup code).
 * It only guards sign-in by password (and by username): `email-otp` and `magic-link` sign a person in without asking for it,
 * so it can't be installed beside them. The hosted pages don't ask for the second step yet, so it is for instances
 * whose own apps own the pages (`pages: "headless"`), which call Better Auth's client (`twoFactor.verifyTotp`).
 */
export const twoFactor: PluginDefinition = {
  kind: 'two-factor',
  options: z.object({
    /** The name an authenticator app shows for the account. Left out: the service's name from the branding. */
    issuer: z.string().min(1).max(60).optional(),
  }).strict(),
  userFields: ['twoFactorEnabled'],
  authorable: true,
  excludes: [
    {
      kind: 'email-otp',
      because:
        'signing in by code skips the second factor, so it would protect nothing',
    },
    {
      kind: 'magic-link',
      because:
        'signing in by link skips the second factor, so it would protect nothing',
    },
  ],
  headlessBecause: 'the hosted pages do not ask for the second step',
}

/**
 * `@better-auth/passkey`: signing in with the device's own lock (a fingerprint, a face, a PIN), with nothing typed and
 * nothing emailed. A passkey is added by a person who is signed in, so it can't be the only way in: the first sign-in is
 * by code, link, password or a provider. The hosted pages offer to add one after a sign-in by code, and offer to sign in
 * with one. It is bound to the sign-in's own host (`baseURL`), the only page that asks for it.
 */
export const passkey: PluginDefinition = {
  kind: 'passkey',
  options: z.object({}).strict(),
  userFields: [],
  authorable: true,
  needsAnotherWayInBecause:
    'a passkey is added by someone already signed in, so they need another way to sign in first: email-otp, magic-link, emailAndPassword or a social provider',
}
