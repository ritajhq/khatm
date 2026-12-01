/** Every string the hosted pages show, by id. Branding overrides them per locale. */
export const DEFAULT_MESSAGES = {
  'signIn.title': 'Sign in',
  'signIn.description': 'Enter your details to continue',
  'signIn.identifier': 'Email or username',
  'signIn.email': 'Email',
  'signIn.password': 'Password',
  'signIn.submit': 'Sign in',
  'signIn.submitting': 'Signing in…',
  'signIn.failed': 'Those details did not work. Check them and try again.',
  'signIn.noAccount': "Don't have an account?",
  'signIn.toSignUp': 'Sign up',
  'signIn.social': 'Or continue with',
  'signIn.link.use': 'Email me a sign-in link instead',
  'signIn.link.email': 'Email',
  'signIn.link.send': 'Email me a link',
  'signIn.link.sending': 'Sending…',
  'signIn.link.sent':
    'If that address can sign in here, a link is on its way. Open it on this device.',
  'signIn.link.tooMany': 'Too many tries. Wait a moment and try again.',
  'signIn.link.sendFailed': 'We could not send a link. Try again.',
  'signIn.link.change': 'Use a different email',
  'signIn.code.use': 'Email me a code instead',
  'signIn.code.usePassword': 'Use a password instead',
  'signIn.code.email': 'Email',
  'signIn.code.send': 'Email me a code',
  'signIn.code.sending': 'Sending…',
  'signIn.code.sendFailed': 'We could not send a code. Try again.',
  'signIn.code.sent': 'If that address can sign in here, a code is on its way.',
  'signIn.code.label': 'Code',
  'signIn.code.submit': 'Sign in',
  'signIn.code.verifying': 'Checking…',
  'signIn.code.failed': 'That code did not work. It may have expired.',
  'signIn.code.tooMany': 'Too many tries. Wait a moment and try again.',
  'signIn.code.resend': 'Send a new code',
  'signIn.code.change': 'Use a different email',
  'signIn.passkey.use': 'Sign in with a passkey',
  'signIn.passkey.working': 'Waiting for your device…',
  'signIn.passkey.failed': 'That did not work. Sign in another way.',
  'passkey.offer.title': 'Sign in faster next time',
  'passkey.offer.description':
    "Use this device's fingerprint, face or PIN instead of a code. They never leave your device.",
  'passkey.offer.add': 'Use this device next time',
  'passkey.offer.adding': 'Waiting for your device…',
  'passkey.offer.skip': 'Not now',
  'passkey.offer.failed': 'We could not set that up. You can sign in with a code as before.',
  /** `{days}` is replaced by how many days. */
  'signIn.remember': 'Keep me signed in on this device for {days} days',
  'signUp.title': 'Create an account',
  'signUp.description': 'It only takes a moment',
  'signUp.name': 'Name',
  'signUp.username': 'Username',
  'signUp.email': 'Email',
  'signUp.password': 'Password',
  'signUp.submit': 'Create account',
  'signUp.submitting': 'Creating account…',
  'signUp.failed': 'We could not create the account.',
  'signUp.haveAccount': 'Already have an account?',
  'signUp.toSignIn': 'Sign in',
  'signUp.verify': 'Check your email to verify your account, then sign in.',
  'error.title': 'Something went wrong',
  'error.description': 'The sign-in could not be completed.',
  'error.back': 'Back to sign in',
  'disabled.title': 'Sign-in is not available',
  'disabled.description': 'This service has no sign-in method turned on.',
} as const

export type MessageId = keyof typeof DEFAULT_MESSAGES

/**
 * The catalog for a locale: the defaults, overridden by the branding's
 * messages for the language (`it-IT` falls back to `it`).
 */
export function resolveMessages(
  overrides: Readonly<Record<string, Readonly<Record<string, string>>>>,
  locale: string,
): Record<MessageId, string> {
  const language = locale.split('-')[0]
  return {
    ...DEFAULT_MESSAGES,
    ...pick(overrides[language], DEFAULT_MESSAGES),
    ...pick(overrides[locale], DEFAULT_MESSAGES),
  }
}

/** Overrides for ids that don't exist are ignored, never shown. */
function pick(
  source: Readonly<Record<string, string>> | undefined,
  known: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source ?? {}).filter(([id]) => id in known),
  )
}

/** Picks the first of the browser's languages that the branding has messages for. */
export function chooseLocale(
  preferred: readonly string[],
  overrides: Readonly<Record<string, unknown>>,
): string {
  for (const locale of preferred) {
    if (locale in overrides || locale.split('-')[0] in overrides) return locale
  }
  return 'en'
}
