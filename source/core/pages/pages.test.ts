import { assertEquals } from '@std/assert'
import { defaultRegistry } from '@khatm/registry'
import { placed } from '@khatm/registry/test-fixtures'
import { InvalidManifestError, parseManifest } from '@khatm/spec'
import {
  chooseLocale,
  DEFAULT_MESSAGES,
  hasSignInMethod,
  offersSignUp,
  pageConfig,
  resolveMessages,
  safeReturnTo,
  themeCss,
} from './index.ts'

function resolved(auth: Record<string, unknown> = {}, branding = {}) {
  return placed(
    defaultRegistry().resolve(parseManifest({
      auth: {
        baseURL: 'https://auth.example.com',
        secrets: [{ version: 1, value: { env: 'S' } }],
        database: { dialect: 'sqlite', url: { env: 'D' } },
        emailAndPassword: { enabled: true },
        plugins: [{ kind: 'username' }],
        applications: [
          {
            kind: 'first-party',
            id: 'admin',
            origin: 'https://admin.example.com',
          },
          {
            kind: 'first-party',
            id: 'dashboard',
            origin: 'https://dashboard.example.com',
            landing: true,
          },
          {
            kind: 'oauth',
            id: 'thirdparty',
            redirectUris: ['https://third.example.org/cb'],
            scopes: ['openid'],
            confidential: true,
            clientSecret: { env: 'THIRDPARTY_SECRET' },
          },
        ],
        session: {
          introspectionURL: 'http://auth:4100/api/auth/get-session',
          issuer: 'example',
          claims: ['email'],
        },
        ...auth,
      },
      branding,
    })),
  )
}

Deno.test('pageConfig: shows what the auth spec turns on and nothing secret', () => {
  const config = pageConfig(resolved({
    socialProviders: {
      github: {
        clientId: { env: 'GH_ID' },
        clientSecret: { env: 'GH_SECRET' },
      },
    },
  }))
  assertEquals(config.username, true)
  assertEquals(config.socialProviders, ['github'])
  assertEquals(config.landing, 'https://dashboard.example.com')
  assertEquals(config.returnOrigins, [
    'https://admin.example.com',
    'https://dashboard.example.com',
  ])
  assertEquals(JSON.stringify(config).includes('GH_SECRET'), false)
  assertEquals(hasSignInMethod(config), true)
  assertEquals(
    hasSignInMethod(
      pageConfig(resolved({ emailAndPassword: { enabled: false } })),
    ),
    false,
  )
})

Deno.test('pageConfig: sign-up is open unless the manifest closes it, and a closed one offers none', () => {
  const open = pageConfig(resolved())
  assertEquals(open.signUp, 'open')
  assertEquals(offersSignUp(open), true)

  const closed = pageConfig(resolved({ signUp: { mode: 'closed' } }))
  assertEquals(closed.signUp, 'closed')
  assertEquals(offersSignUp(closed), false)
  // Signing in is untouched: only creating an account goes.
  assertEquals(hasSignInMethod(closed), true)

  // Nothing to offer sign-up with when email and password is off.
  assertEquals(
    offersSignUp(
      pageConfig(resolved({ emailAndPassword: { enabled: false } })),
    ),
    false,
  )
})

Deno.test("safeReturnTo: only the service's own apps, never an open redirect", () => {
  const config = pageConfig(resolved())
  const dashboard = 'https://dashboard.example.com'
  assertEquals(
    safeReturnTo('https://admin.example.com/users?x=1', config),
    'https://admin.example.com/users?x=1',
  )
  for (
    const attempt of [
      'https://evil.example.com/',
      'https://admin.example.com.evil.com/',
      'https://admin.example.com@evil.com/',
      'javascript:alert(1)',
      '//evil.com',
      'not a url',
      '',
      null,
    ]
  ) {
    assertEquals(safeReturnTo(attempt, config), dashboard, String(attempt))
  }
  assertEquals(
    safeReturnTo('https://x.test', { returnOrigins: [], landing: undefined }),
    '/',
  )
})

Deno.test('messages: branding overrides the defaults, by locale, ignoring unknown ids', () => {
  const overrides = {
    it: { 'signIn.title': 'Accedi', 'nonsense.id': 'never shown' },
    'it-CH': { 'signIn.submit': 'Entra' },
  }
  const italian = resolveMessages(overrides, 'it-CH')
  assertEquals(italian['signIn.title'], 'Accedi')
  assertEquals(italian['signIn.submit'], 'Entra')
  assertEquals(italian['signIn.password'], DEFAULT_MESSAGES['signIn.password'])
  assertEquals('nonsense.id' in italian, false)
  assertEquals(resolveMessages(overrides, 'en')['signIn.title'], 'Sign in')
  assertEquals(chooseLocale(['fr', 'it-IT', 'en'], overrides), 'it-IT')
  assertEquals(chooseLocale(['fr'], overrides), 'en')
})

Deno.test('themeCss: tokens become custom properties, and bad ones are refused at parse time', () => {
  assertEquals(
    themeCss({ primary: 'oklch(0.5 0.2 250)', 'card-foreground': '#111' }),
    ':root{--card-foreground:#111;--primary:oklch(0.5 0.2 250);}',
  )
  assertEquals(themeCss({}), '')
  assertEquals(themeCss({ 'x;y': '1', ok: 'red; } body { display:none' }), '')
  for (
    const value of [
      'url(https://evil/x)',
      'red;}',
      '/* c */',
      '@import x',
      '\\41',
    ]
  ) {
    let thrown = false
    try {
      resolved({}, { tokens: { primary: value } })
    } catch (error) {
      thrown = error instanceof InvalidManifestError
    }
    assertEquals(thrown, true, value)
  }
})

Deno.test('themeCss: parts become :root scoped rules on their data-khatm-part, only for known parts', () => {
  assertEquals(
    themeCss({ primary: 'red' }, {
      card: { 'border-radius': '0', 'box-shadow': 'none' },
      submit: { 'text-transform': 'uppercase' },
    }),
    ':root{--primary:red;}' +
      ':root [data-khatm-part="card"]{border-radius:0;box-shadow:none;}' +
      ':root [data-khatm-part="submit"]{text-transform:uppercase;}',
  )
  assertEquals(
    themeCss({}, {
      body: { color: 'red' },
      card: { color: 'red;}body{display:none' },
    }),
    '',
  )
})

Deno.test('pageConfig: carries slots per locale, sanitized again', () => {
  const config = pageConfig(resolved({}, {
    slots: {
      en: { legal: '<p>See <a href="https://example.com/terms">terms</a></p>' },
      it: { footer: 'Ciao' },
    },
  }))
  assertEquals(config.slots, {
    en: {
      legal:
        '<p>See <a href="https://example.com/terms" rel="noopener noreferrer">terms</a></p>',
    },
    it: { footer: 'Ciao' },
  })
  assertEquals(pageConfig(resolved()).slots, {})
})

Deno.test('pageConfig: the code plugin turns on code sign-in, and is a sign-in method on its own', () => {
  const smtp = {
    name: 'email.smtp',
    params: { host: 'mail.internal', from: 'hi@example.com' },
  }
  const byCode = pageConfig(resolved({
    emailAndPassword: { enabled: false },
    plugins: [{ kind: 'email-otp' }],
    hooks: [smtp],
  }))
  assertEquals(byCode.emailOtp, true)
  assertEquals(hasSignInMethod(byCode), true)
  assertEquals(offersSignUp(byCode), false)

  const without = pageConfig(resolved({ emailAndPassword: { enabled: false } }))
  assertEquals(without.emailOtp, false)
  assertEquals(hasSignInMethod(without), false)
})

Deno.test('messages: every code sign-in message has a default, and branding can override it', () => {
  const ids = Object.keys(DEFAULT_MESSAGES).filter((id) =>
    id.startsWith('signIn.code.')
  )
  assertEquals(ids.length > 5, true)
  assertEquals(
    resolveMessages({ it: { 'signIn.code.send': 'Inviami un codice' } }, 'it')[
      'signIn.code.send'
    ],
    'Inviami un codice',
  )
})

Deno.test('pageConfig: the link plugin turns on link sign-in, and is a sign-in method on its own', () => {
  const smtp = {
    name: 'email.smtp',
    params: { host: 'mail.internal', from: 'hi@example.com' },
  }
  const byLink = pageConfig(resolved({
    emailAndPassword: { enabled: false },
    plugins: [{ kind: 'magic-link' }],
    hooks: [smtp],
  }))
  assertEquals([byLink.magicLink, byLink.emailOtp], [true, false])
  assertEquals(hasSignInMethod(byLink), true)

  assertEquals(pageConfig(resolved()).magicLink, false)
})

Deno.test('pageConfig: the pages offer to keep a person signed in only when sessions are remembered, for that many days', () => {
  assertEquals(pageConfig(resolved()).rememberDays, undefined)
  assertEquals(
    pageConfig(resolved({ sessionPolicy: { expiresInSeconds: 28_800, rememberedExpiresInSeconds: 2_592_000 } })).rememberDays,
    30,
  )
  assertEquals(
    pageConfig(resolved({ sessionPolicy: { expiresInSeconds: 300, rememberedExpiresInSeconds: 3600 } })).rememberDays,
    1,
  )
})

Deno.test('pageConfig: passkeys are offered only when the plugin is installed', () => {
  assertEquals(pageConfig(resolved()).passkey, false)
  assertEquals(pageConfig(resolved({ plugins: [{ kind: 'username' }, { kind: 'passkey' }] })).passkey, true)
})
