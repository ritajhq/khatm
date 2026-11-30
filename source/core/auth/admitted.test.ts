import { assert, assertEquals } from '@std/assert'
import { Administration } from './administration.ts'
import { type Auth, createAuth } from './create-auth.ts'
import {
  ADMISSION_SECRET,
  FakeAdmissionService,
} from './fake-admission-service.ts'
import { FakeMailService, SHARED } from './fake-mail-service.ts'
import { runMigrations } from './migrations.ts'
import {
  BASE_URL,
  fakeSource,
  resolvedSqlite,
  secretValues,
  sessionOf,
} from './test-support.ts'

interface Instance {
  auth: Auth
  mail: FakeMailService
  admission: FakeAdmissionService
}

/** A worker whose sign-up is `admitted`, over a migrated SQLite file. `before` runs on a worker with sign-up open, to make the people who already have accounts. */
async function withAdmission(
  use: (instance: Instance) => Promise<void>,
  before?: (auth: Auth) => Promise<void>,
): Promise<void> {
  const dir = Deno.makeTempDirSync({ prefix: 'khatm-admitted-' })
  const mail = new FakeMailService()
  const admission = new FakeAdmissionService()
  const source = fakeSource({
    ...secretValues(`${dir}/auth.db`),
    MAIL_WEBHOOK_URL: mail.url,
    MAIL_WEBHOOK_SECRET: SHARED,
    ADMIT_WEBHOOK_URL: admission.url,
    ADMIT_WEBHOOK_SECRET: ADMISSION_SECRET,
  })
  const hooks = [
    {
      name: 'email.webhook',
      params: {
        url: { env: 'MAIL_WEBHOOK_URL' },
        secret: { env: 'MAIL_WEBHOOK_SECRET' },
      },
    },
    {
      name: 'admit.webhook',
      params: {
        url: { env: 'ADMIT_WEBHOOK_URL' },
        secret: { env: 'ADMIT_WEBHOOK_SECRET' },
      },
    },
  ]
  const admitted = resolvedSqlite({
    signUp: { mode: 'admitted' },
    plugins: [{ kind: 'email-otp' }],
    hooks,
  })
  await runMigrations(admitted, source)
  try {
    if (before) {
      const first = createAuth(
        resolvedSqlite({ hooks: [hooks[0]] }),
        source,
        { quiet: true },
      )
      try {
        await before(first.auth)
      } finally {
        await first.close()
      }
    }
    const created = createAuth(admitted, source, { quiet: true })
    try {
      await use({ auth: created.auth, mail, admission })
    } finally {
      await created.close()
    }
  } finally {
    await mail.close()
    await admission.close()
    Deno.removeSync(dir, { recursive: true })
  }
}

function post(auth: Auth, path: string, body: unknown): Promise<Response> {
  return auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify(body),
    }),
  )
}

const askForCode = (auth: Auth, email: string) =>
  post(auth, '/email-otp/send-verification-otp', { email, type: 'sign-in' })

const signInWith = (auth: Auth, email: string, otp: string) =>
  post(auth, '/sign-in/email-otp', { email, otp })

const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

async function users(auth: Auth) {
  const administration = new Administration(auth)
  await administration.ensureServiceUser()
  return (await administration.list({})).users
}

const registerWithPassword = (auth: Auth, email: string) =>
  post(auth, '/sign-up/email', {
    email,
    password: 'a-long-enough-password',
    name: 'Ada',
  })

Deno.test('admitted: an address the service admits is sent a code, and entering it registers the person with a verified email', async () => {
  await withAdmission(async ({ auth, mail, admission }) => {
    admission.admitted.add('ada@example.com')

    const asked = await askForCode(auth, 'ada@example.com')
    assertEquals(asked.status, 200)
    const { code } = await mail.next()
    assert(code)

    const signedIn = await signInWith(auth, 'ada@example.com', code)
    assertEquals(signedIn.status, 200)
    const cookie = signedIn.headers.getSetCookie().map((c) => c.split(';')[0])
      .join('; ')
    assertEquals((await sessionOf(auth, cookie))?.user.email, 'ada@example.com')
    assertEquals(
      (await users(auth)).map((user) => [user.email, user.emailVerified]),
      [['ada@example.com', true]],
    )
  })
})

Deno.test('admitted: an address the service refuses gets the same answer, no mail and no account', async () => {
  await withAdmission(async ({ auth, mail, admission }) => {
    admission.admitted.add('ada@example.com')
    const admittedAnswer = await askForCode(auth, 'ada@example.com')
    const refusedAnswer = await askForCode(auth, 'stranger@example.com')
    assertEquals(refusedAnswer.status, admittedAnswer.status)
    assertEquals(await refusedAnswer.json(), await admittedAnswer.json())

    await mail.next()
    await settle()
    assertEquals(mail.received.map((m) => m.to), ['ada@example.com'])

    const guessed = await signInWith(auth, 'stranger@example.com', '123456')
    assert(guessed.status >= 400)
    assertEquals(guessed.headers.getSetCookie(), [])
    assertEquals(await users(auth), [])
  })
})

Deno.test('admitted: if the service is down nobody new is admitted, and the people who have accounts still get their codes', async () => {
  await withAdmission(async ({ auth, mail, admission }) => {
    admission.admitted.add('newcomer@example.com')
    admission.behaviour = 'down'

    await askForCode(auth, 'newcomer@example.com')
    await askForCode(auth, 'ada@example.com')
    const { to } = await mail.next()
    await settle()
    assertEquals([to, mail.received.length], ['ada@example.com', 1])
    // The person who has an account was never asked about.
    assertEquals(admission.asked, ['newcomer@example.com'])
  }, async (auth) => {
    const response = await registerWithPassword(auth, 'ada@example.com')
    assertEquals(response.status, 200)
  })
})

Deno.test('admitted: a password registration is refused even for an admitted address, so nobody can claim an address they do not own', async () => {
  await withAdmission(async ({ auth, admission }) => {
    admission.admitted.add('ada@example.com')
    const response = await registerWithPassword(auth, 'ada@example.com')
    assertEquals(response.status, 400)
    assertEquals(
      (await response.json()).code,
      'EMAIL_PASSWORD_SIGN_UP_DISABLED',
    )
    assertEquals(await users(auth), [])
    // It wasn't even worth asking.
    assertEquals(admission.asked, [])
  })
})

Deno.test('admitted: a code that reaches user creation without the check before sending still does not register a refused address', async () => {
  await withAdmission(async ({ auth, admission }) => {
    // A code made for an address nobody admitted, as if it had slipped past.
    const code = await (auth.api as unknown as {
      createVerificationOTP(
        input: { body: { email: string; type: string } },
      ): Promise<string>
    }).createVerificationOTP({
      body: { email: 'stranger@example.com', type: 'sign-in' },
    })

    const refused = await signInWith(auth, 'stranger@example.com', code)
    assertEquals(refused.status, 403)
    assertEquals(refused.headers.getSetCookie(), [])
    assertEquals(await users(auth), [])
    assertEquals(admission.asked, ['stranger@example.com'])
  })
})

Deno.test('admitted: an address is sent one code per cooldown, whether or not it can sign in', async () => {
  await withAdmission(async ({ auth, mail, admission }) => {
    admission.admitted.add('ada@example.com')

    const first = await askForCode(auth, 'ada@example.com')
    assertEquals(first.status, 200)
    await mail.next()
    const again = await askForCode(auth, 'ada@example.com')
    assertEquals(again.status, 429)

    // A refused address is held to it too, so the wait doesn't tell which can.
    assertEquals((await askForCode(auth, 'stranger@example.com')).status, 200)
    assertEquals((await askForCode(auth, 'stranger@example.com')).status, 429)

    await settle()
    assertEquals(mail.received.length, 1)
  })
})
