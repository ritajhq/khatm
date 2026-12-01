import { assertEquals, assertThrows } from '@std/assert'
import { defaultRegistry, UnresolvableManifestError } from './registry.ts'
import { portal } from './test-fixtures.ts'

const registry = defaultRegistry()

const WEBHOOK = {
  name: 'email.webhook',
  params: {
    url: { env: 'MAIL_WEBHOOK_URL' },
    secret: { env: 'MAIL_WEBHOOK_SECRET' },
  },
}
const SMTP = {
  name: 'email.smtp',
  params: {
    host: 'mail.internal',
    port: 1025,
    from: 'Clinic <hi@clinic.test>',
  },
}

function problemsOf(auth: Record<string, unknown>): string[] {
  return assertThrows(
    () => registry.resolve(portal(auth)),
    UnresolvableManifestError,
  ).problems
}

Deno.test('Registry: knows what fills the mail slot and the admission slot', () => {
  assertEquals(
    registry.listCapabilities().map((c) => [c.name, c.slot]),
    [
      ['admit.webhook', 'admission'],
      ['email.smtp', 'mail'],
      ['email.webhook', 'mail'],
    ],
  )
})

Deno.test('Registry: a manifest with either mail capability resolves', () => {
  for (const hook of [WEBHOOK, SMTP]) {
    assertEquals(registry.resolve(portal({ hooks: [hook] })).auth.hooks, [hook])
  }
})

Deno.test('Registry: an unknown capability is named, with where it is', () => {
  assertEquals(problemsOf({ hooks: [{ name: 'email.carrier-pigeon' }] }), [
    'auth.hooks.0: Unknown capability "email.carrier-pigeon"',
  ])
})

Deno.test('Registry: capability parameters are checked, and each problem has its path', () => {
  const problems = problemsOf({
    hooks: [{ name: 'email.webhook', params: { url: 'not a url' } }],
  })
  assertEquals(problems.map((p) => p.split(':')[0]).sort(), [
    'auth.hooks.0.params.secret',
    'auth.hooks.0.params.url',
  ])
})

Deno.test('Registry: smtp credentials go together', () => {
  assertEquals(
    problemsOf({
      hooks: [{
        name: 'email.smtp',
        params: { ...SMTP.params, user: { env: 'SMTP_USER' } },
      }],
    }),
    ['auth.hooks.0.params: user and password go together'],
  )
})

Deno.test('Registry: a slot is filled once', () => {
  assertEquals(problemsOf({ hooks: [SMTP, WEBHOOK] }), [
    'auth.hooks.1: "email.webhook" fills the mail slot, which "email.smtp" already fills',
  ])
})

Deno.test('Registry: requiring verified emails needs something that sends mail', () => {
  const required = {
    emailAndPassword: { enabled: true, requireVerification: true },
  }
  assertEquals(
    problemsOf(required).map((p) => p.split(':')[0]),
    ['auth.emailAndPassword.requireVerification'],
  )
  registry.resolve(portal({ ...required, hooks: [SMTP] }))
})

Deno.test('Registry: email-otp needs something that sends mail, and its options are checked', () => {
  const otp = (options: Record<string, unknown> = {}) => ({
    plugins: [{ kind: 'username' }, { kind: 'email-otp', options }],
  })
  assertEquals(
    problemsOf(otp()),
    [
      'auth.plugins.1: "email-otp" needs a capability for the mail slot; add one to auth.hooks, such as email.smtp or email.webhook',
    ],
  )
  registry.resolve(portal({
    ...otp({ otpLength: 8, expiresInSeconds: 600, allowedAttempts: 5 }),
    hooks: [SMTP],
  }))

  const bad = problemsOf({
    ...otp({ otpLength: 3, storeOTP: 'plain', disableSignUp: false }),
    hooks: [SMTP],
  }).map((problem) => problem.split(':')[0])
  assertEquals(bad.length, 2)
  assertEquals(bad.includes('auth.plugins.1.options.otpLength'), true)
})

Deno.test('Registry: email-otp adds no user field, so no claim comes from it', () => {
  assertEquals(registry.plugin('email-otp')?.userFields, [])
  assertEquals(registry.plugin('email-otp')?.authorable, true)
})

const ADMIT = {
  name: 'admit.webhook',
  params: {
    url: { env: 'ADMIT_WEBHOOK_URL' },
    secret: { env: 'ADMIT_WEBHOOK_SECRET' },
  },
}
const ADMITTED = {
  signUp: { mode: 'admitted' },
  plugins: [{ kind: 'username' }, { kind: 'email-otp' }],
  hooks: [SMTP, ADMIT],
}

Deno.test('Registry: admitted needs an admission capability and the code plugin, and resolves with both', () => {
  registry.resolve(portal(ADMITTED))

  assertEquals(
    problemsOf({ ...ADMITTED, hooks: [SMTP] }).map((p) => p.split(':')[0]),
    ['auth.signUp.mode'],
  )
  assertEquals(
    problemsOf({ ...ADMITTED, plugins: [{ kind: 'username' }] }).map((p) =>
      p.split(':')[0]
    ),
    ['auth.signUp.mode'],
  )
})

Deno.test('Registry: an admission capability with any other mode is refused, because the operator would think registration is gated', () => {
  for (const mode of [undefined, { mode: 'open' }, { mode: 'closed' }]) {
    const problems = problemsOf({
      ...ADMITTED,
      ...(mode === undefined ? { signUp: undefined } : { signUp: mode }),
    })
    assertEquals(problems.length, 1)
    assertEquals(problems[0].startsWith('auth.hooks: "admit.webhook"'), true)
  }
})

Deno.test('Registry: admit.webhook takes a url and a secret, and nothing else', () => {
  const problems = problemsOf({
    ...ADMITTED,
    hooks: [SMTP, {
      name: 'admit.webhook',
      params: { url: 'not a url', extra: 1 },
    }],
  }).map((p) => p.split(':')[0])
  assertEquals(problems.length >= 2, true)
})

Deno.test('Registry: magic-link needs something that sends mail, and its options are checked', () => {
  const link = (options: Record<string, unknown> = {}) => ({
    plugins: [{ kind: 'username' }, { kind: 'magic-link', options }],
  })
  assertEquals(
    problemsOf(link()),
    [
      'auth.plugins.1: "magic-link" needs a capability for the mail slot; add one to auth.hooks, such as email.smtp or email.webhook',
    ],
  )
  registry.resolve(
    portal({ ...link({ expiresInSeconds: 600 }), hooks: [SMTP] }),
  )
  assertEquals(
    problemsOf({
      ...link({ expiresInSeconds: 5, storeToken: 'plain' }),
      hooks: [SMTP],
    }).length,
    2,
  )
})

Deno.test('Registry: two-factor is for apps that own their pages, and cannot sit beside a sign-in that skips it', () => {
  const twoFactor = { plugins: [{ kind: 'username' }, { kind: 'two-factor' }] }
  const headless = (auth: Record<string, unknown>) =>
    registry.resolve({
      ...portal(auth),
      branding: { ...portal().branding, pages: 'headless' },
    })

  assertEquals(
    problemsOf(twoFactor).map((p) => p.split(':')[0]),
    ['auth.plugins.1'],
  )
  assertEquals(
    problemsOf(twoFactor)[0].includes('needs branding.pages "headless"'),
    true,
  )
  headless(twoFactor)

  const beside = (kind: string) => () =>
    headless({
      plugins: [{ kind: 'username' }, { kind: 'two-factor' }, { kind }],
      hooks: [SMTP],
    })
  for (const kind of ['email-otp', 'magic-link']) {
    const error = assertThrows(beside(kind), UnresolvableManifestError)
    assertEquals(
      error.problems.some((p) => p.includes(`beside "${kind}"`)),
      true,
    )
  }
})

Deno.test('Registry: a passkey is a way back in, never the only way in', () => {
  assertEquals(
    problemsOf({ plugins: [{ kind: 'username' }, { kind: 'passkey' }], emailAndPassword: { enabled: false } }).some((p) =>
      p.startsWith('auth.plugins.1: "passkey" can\'t be the only way to sign in')
    ),
    true,
  )
  registry.resolve(portal({ plugins: [{ kind: 'username' }, { kind: 'passkey' }] }))
  registry.resolve(portal({
    emailAndPassword: { enabled: false },
    plugins: [{ kind: 'username' }, { kind: 'email-otp' }, { kind: 'passkey' }],
    hooks: [SMTP],
  }))
  assertEquals(problemsOf({ plugins: [{ kind: 'username' }, { kind: 'passkey', options: { rpID: 'x' } }] }).length > 0, true)
})
