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

Deno.test('Registry: knows email.smtp and email.webhook, and both fill the mail slot', () => {
  assertEquals(
    registry.listCapabilities().map((c) => [c.name, c.slot]),
    [['email.smtp', 'mail'], ['email.webhook', 'mail']],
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
