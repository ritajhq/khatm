import { assert, assertEquals, assertMatch } from '@std/assert'
import { DatabaseSync } from 'node:sqlite'
import { Administration } from './administration.ts'
import { type Auth, createAuth } from './create-auth.ts'
import { FakeMailService, SHARED } from './fake-mail-service.ts'
import { runMigrations } from './migrations.ts'
import {
  BASE_URL,
  fakeSource,
  resolvedSqlite,
  secretValues,
  sessionOf,
} from './test-support.ts'

const MAIL_HOOK = {
  name: 'email.webhook',
  params: {
    url: { env: 'MAIL_WEBHOOK_URL' },
    secret: { env: 'MAIL_WEBHOOK_SECRET' },
  },
}

interface Instance {
  auth: Auth
  service: FakeMailService
  database: string
}

/** A worker with the code plugin on, over a migrated SQLite file. `before` runs on a first worker, with the same database. */
async function withCodes(
  overrides: Record<string, unknown>,
  use: (instance: Instance) => Promise<void>,
  options: Record<string, unknown> = {},
  before?: (instance: Instance) => Promise<void>,
): Promise<void> {
  const dir = Deno.makeTempDirSync({ prefix: 'khatm-otp-' })
  const service = new FakeMailService()
  const database = `${dir}/auth.db`
  const source = fakeSource({
    ...secretValues(database),
    MAIL_WEBHOOK_URL: service.url,
    MAIL_WEBHOOK_SECRET: SHARED,
  })
  const manifest = (extra: Record<string, unknown>) =>
    resolvedSqlite({
      hooks: [MAIL_HOOK],
      plugins: [{ kind: 'email-otp', options }],
      ...extra,
    })
  await runMigrations(manifest({}), source)
  try {
    if (before) {
      const first = createAuth(manifest({}), source, { quiet: true })
      try {
        await before({ auth: first.auth, service, database })
      } finally {
        await first.close()
      }
    }
    const created = createAuth(manifest(overrides), source, { quiet: true })
    try {
      await use({ auth: created.auth, service, database })
    } finally {
      await created.close()
    }
  } finally {
    await service.close()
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

const askForCode = (auth: Auth, email: string, type = 'sign-in') =>
  post(auth, '/email-otp/send-verification-otp', { email, type })

const signInWith = (auth: Auth, email: string, otp: string) =>
  post(auth, '/sign-in/email-otp', { email, otp })

const cookieOf = (response: Response) =>
  response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')

const CLOSED = { signUp: { mode: 'closed' } }

async function known(instance: Instance, email = 'ada@example.com') {
  const response = await instance.auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({
        email,
        password: 'a-long-enough-password',
        name: 'Ada',
      }),
    }),
  )
  assertEquals(response.status, 200)
  await response.body?.cancel()
}

Deno.test('email-otp: a code goes to the mail service, with no link, and signs the person in', async () => {
  await withCodes({}, async ({ auth, service }) => {
    const asked = await askForCode(auth, 'ada@example.com')
    assertEquals(asked.status, 200)

    const mail = await service.next()
    assertEquals(mail.kind, 'sign-in-code')
    assertEquals(mail.to, 'ada@example.com')
    assertMatch(mail.code!, /^\d{6}$/)
    assertEquals(mail.url, undefined)
    assertEquals(mail.expiresInSeconds, 300)

    const signedIn = await signInWith(auth, 'ada@example.com', mail.code!)
    assertEquals(signedIn.status, 200)
    assertEquals(
      (await sessionOf(auth, cookieOf(signedIn)))?.user.email,
      'ada@example.com',
    )
  })
})

Deno.test('email-otp: a person who signs in by code has a verified email', async () => {
  await withCodes({}, async ({ auth, service }) => {
    await askForCode(auth, 'ada@example.com')
    const { code } = await service.next()
    await signInWith(auth, 'ada@example.com', code!)

    const administration = new Administration(auth)
    await administration.ensureServiceUser()
    const { users } = await administration.list({})
    assertEquals(
      users.map((user) => [user.email, user.emailVerified]),
      [['ada@example.com', true]],
    )
  })
})

Deno.test('email-otp: a closed instance sends a code to a person it has, and signs them in as themselves', async () => {
  await withCodes(
    CLOSED,
    async ({ auth, service }) => {
      await askForCode(auth, 'ada@example.com')
      const { code } = await service.next()
      const signedIn = await signInWith(auth, 'ada@example.com', code!)
      assertEquals(signedIn.status, 200)

      const administration = new Administration(auth)
      await administration.ensureServiceUser()
      const { users } = await administration.list({})
      assertEquals(users.length, 1)
    },
    {},
    (instance) => known(instance),
  )
})

Deno.test('email-otp: a closed instance answers alike for an unknown address, sends nothing and makes no user', async () => {
  await withCodes(
    CLOSED,
    async ({ auth, service }) => {
      const known = await askForCode(auth, 'ada@example.com')
      const unknown = await askForCode(auth, 'nobody@example.com')
      assertEquals(unknown.status, known.status)
      assertEquals(await unknown.json(), await known.json())

      await service.next()
      await new Promise((resolve) => setTimeout(resolve, 100))
      assertEquals(service.received.map((mail) => mail.to), ['ada@example.com'])

      const guessed = await signInWith(auth, 'nobody@example.com', '123456')
      assert(guessed.status >= 400)
      assertEquals(guessed.headers.getSetCookie(), [])

      const administration = new Administration(auth)
      await administration.ensureServiceUser()
      const { users } = await administration.list({})
      assertEquals(users.map((user) => user.email), ['ada@example.com'])
    },
    {},
    (instance) => known(instance),
  )
})

Deno.test('email-otp: a wrong code is refused, and the right one stops working after the allowed attempts', async () => {
  await withCodes({}, async ({ auth, service }) => {
    await askForCode(auth, 'ada@example.com')
    const { code } = await service.next()
    const wrong = code === '000000' ? '111111' : '000000'

    for (let attempt = 0; attempt < 2; attempt++) {
      const refused = await signInWith(auth, 'ada@example.com', wrong)
      assertEquals(refused.status, 400)
      assertEquals(refused.headers.getSetCookie(), [])
    }
    const dead = await signInWith(auth, 'ada@example.com', code!)
    assertEquals(dead.status, 403)
    assertEquals(dead.headers.getSetCookie(), [])
  }, { allowedAttempts: 2 })
})

Deno.test('email-otp: a code works once', async () => {
  await withCodes({}, async ({ auth, service }) => {
    await askForCode(auth, 'ada@example.com')
    const { code } = await service.next()
    assertEquals((await signInWith(auth, 'ada@example.com', code!)).status, 200)
    assert((await signInWith(auth, 'ada@example.com', code!)).status >= 400)
  })
})

Deno.test("email-otp: the length and the lifetime are the manifest's", async () => {
  await withCodes({}, async ({ auth, service }) => {
    await askForCode(auth, 'ada@example.com')
    const mail = await service.next()
    assertMatch(mail.code!, /^\d{8}$/)
    assertEquals(mail.expiresInSeconds, 600)
  }, { otpLength: 8, expiresInSeconds: 600 })
})

Deno.test('email-otp: what is stored is not the code', async () => {
  await withCodes({}, async ({ auth, service, database }) => {
    await askForCode(auth, 'ada@example.com')
    const { code } = await service.next()

    const db = new DatabaseSync(database)
    try {
      const rows = db.prepare('SELECT value FROM verification').all() as {
        value: string
      }[]
      assert(rows.length > 0)
      for (const row of rows) assert(!row.value.includes(code!))
    } finally {
      db.close()
    }
  })
})

Deno.test("email-otp: it only signs in. The plugin's other uses are off, and a code asked for another purpose is not mailed", async () => {
  await withCodes(
    {},
    async ({ auth, service }) => {
      for (
        const path of [
          '/email-otp/verify-email',
          '/email-otp/check-verification-otp',
          '/email-otp/request-password-reset',
          '/forget-password/email-otp',
          '/email-otp/reset-password',
          '/email-otp/request-email-change',
          '/email-otp/change-email',
        ]
      ) {
        const response = await post(auth, path, {
          email: 'ada@example.com',
          otp: '123456',
          newPassword: 'a-brand-new-password',
        })
        assertEquals(response.status, 404, path)
        await response.body?.cancel()
      }

      const other = await askForCode(auth, 'ada@example.com', 'forget-password')
      await other.body?.cancel()
      await new Promise((resolve) => setTimeout(resolve, 100))
      assertEquals(service.received, [])
    },
    {},
    (instance) => known(instance),
  )
})
