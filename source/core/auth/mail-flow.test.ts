import { assert, assertEquals, assertThrows } from '@std/assert'
import type { PlacedManifest } from '@khatm/spec'
import { Administration } from './administration.ts'
import { type Auth, createAuth } from './create-auth.ts'
import { UnknownCapabilityError } from './capabilities.ts'
import { type Mail } from './mail.ts'
import { runMigrations } from './migrations.ts'
import {
  BASE_URL,
  fakeSource,
  resolvedSqlite,
  secretValues,
  sessionOf,
} from './test-support.ts'
import { WebhookSignature } from './webhook-signature.ts'

const PASSWORD = 'a-long-enough-password'
const SHARED = 'the-shared-secret'

/** What the consumer's mail service receives, checked the way it is meant to. */
class FakeMailService {
  readonly received: (Mail & { id: string })[] = []
  readonly refused: string[] = []
  status = 204
  private readonly server: Deno.HttpServer
  private waiting: (() => void)[] = []

  constructor() {
    this.server = Deno.serve(
      { hostname: '127.0.0.1', port: 0, onListen: () => {} },
      async (request) => {
        const body = await request.text()
        const genuine = await new WebhookSignature(SHARED)
          .accepts(request.headers, body, new Date())
        if (!genuine) {
          this.refused.push(body)
          return new Response(null, { status: 401 })
        }
        this.received.push(JSON.parse(body))
        this.waiting.splice(0).forEach((wake) => wake())
        return new Response(null, { status: this.status })
      },
    )
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.addr as Deno.NetAddr).port}/send`
  }

  /** The mail that arrives next, or the one that already has, past `seen`. */
  async next(seen = 0): Promise<Mail & { id: string }> {
    const deadline = Date.now() + 2_000
    while (this.received.length <= seen) {
      if (Date.now() > deadline) throw new Error('No mail arrived')
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve)
        setTimeout(resolve, 50)
      })
    }
    return this.received[seen]
  }

  close(): Promise<void> {
    return this.server.shutdown()
  }
}

async function withInstance(
  overrides: Record<string, unknown>,
  use: (instance: {
    auth: Auth
    service: FakeMailService
    failures: string[]
  }) => Promise<void>,
): Promise<void> {
  const dir = Deno.makeTempDirSync({ prefix: 'khatm-mail-' })
  const service = new FakeMailService()
  const source = fakeSource({
    ...secretValues(`${dir}/auth.db`),
    MAIL_WEBHOOK_URL: service.url,
    MAIL_WEBHOOK_SECRET: SHARED,
  })
  const manifest = resolvedSqlite({
    hooks: [{
      name: 'email.webhook',
      params: {
        url: { env: 'MAIL_WEBHOOK_URL' },
        secret: { env: 'MAIL_WEBHOOK_SECRET' },
      },
    }],
    ...overrides,
  })
  await runMigrations(manifest, source)
  const created = createAuth(manifest, source, { quiet: true })
  try {
    await use({ auth: created.auth, service, failures: [] })
  } finally {
    await created.close()
    await service.close()
    Deno.removeSync(dir, { recursive: true })
  }
}

const REQUIRED = {
  emailAndPassword: { enabled: true, requireVerification: true },
}

function post(
  auth: Auth,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: BASE_URL,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  )
}

const signUp = (auth: Auth, email: string, headers = {}) =>
  post(
    auth,
    '/sign-up/email',
    { email, password: PASSWORD, name: 'Ada' },
    headers,
  )

Deno.test('mail: signing up where emails must be verified sends the link to the mail service, in the language asked for', async () => {
  await withInstance(REQUIRED, async ({ auth, service }) => {
    const response = await signUp(auth, 'ada@example.com', {
      'accept-language': 'it-IT,it;q=0.9,en;q=0.8',
    })
    assertEquals(response.status, 200)
    assertEquals(
      response.headers.getSetCookie(),
      [],
      'no session before the email is verified',
    )

    const mail = await service.next()
    assertEquals(mail.kind, 'verify-email')
    assertEquals(mail.to, 'ada@example.com')
    assertEquals(mail.locale, 'it-IT')
    assertEquals(mail.expiresInSeconds, 3600)
    assert(mail.url.startsWith(`${BASE_URL}/api/auth/verify-email?token=`))
    assertEquals(service.refused, [])
  })
})

Deno.test('mail: following the link verifies the email and signs the person in', async () => {
  await withInstance(REQUIRED, async ({ auth, service }) => {
    await signUp(auth, 'ada@example.com')
    const { url } = await service.next()

    const verified = await auth.handler(
      new Request(url, { redirect: 'manual' }),
    )
    assert(verified.status < 400, `verify answered ${verified.status}`)
    const cookie = verified.headers.getSetCookie()
      .map((c) => c.split(';')[0]).join('; ')
    assertEquals((await sessionOf(auth, cookie))?.user.email, 'ada@example.com')

    const administration = new Administration(auth)
    await administration.ensureServiceUser()
    const { users } = await administration.list({})
    assertEquals(users.map((user) => user.emailVerified), [true])
  })
})

Deno.test('mail: signing in before verifying is refused and sends the link again', async () => {
  await withInstance(REQUIRED, async ({ auth, service }) => {
    await signUp(auth, 'ada@example.com')
    await service.next()

    const refused = await post(auth, '/sign-in/email', {
      email: 'ada@example.com',
      password: PASSWORD,
    })
    assertEquals(refused.status, 403)
    assertEquals(refused.headers.getSetCookie(), [])

    const again = await service.next(1)
    assertEquals(again.kind, 'verify-email')
  })
})

Deno.test('mail: a forgotten password is reset with the emailed link', async () => {
  await withInstance(
    { emailAndPassword: { enabled: true } },
    async ({ auth, service }) => {
      await signUp(auth, 'ada@example.com')

      const asked = await post(auth, '/request-password-reset', {
        email: 'ada@example.com',
        redirectTo: `${BASE_URL}/login`,
      })
      assertEquals(asked.status, 200)
      const mail = await service.next()
      assertEquals(mail.kind, 'reset-password')
      assertEquals(mail.to, 'ada@example.com')

      const token = new URL(mail.url).pathname.split('/').at(-1)!
      const reset = await post(auth, '/reset-password', {
        token,
        newPassword: 'a-brand-new-password',
      })
      assertEquals(reset.status, 200)

      const signedIn = await post(auth, '/sign-in/email', {
        email: 'ada@example.com',
        password: 'a-brand-new-password',
      })
      assertEquals(signedIn.status, 200)
    },
  )
})

Deno.test('mail: asking for a reset answers alike for an address with no account, and sends nothing', async () => {
  await withInstance(
    { emailAndPassword: { enabled: true } },
    async ({ auth, service }) => {
      await signUp(auth, 'ada@example.com')
      const body = (email: string) => ({
        email,
        redirectTo: `${BASE_URL}/login`,
      })

      const known = await post(
        auth,
        '/request-password-reset',
        body('ada@example.com'),
      )
      const unknown = await post(
        auth,
        '/request-password-reset',
        body('nobody@example.com'),
      )
      assertEquals(unknown.status, known.status)
      assertEquals(await unknown.json(), await known.json())

      await service.next()
      await new Promise((resolve) => setTimeout(resolve, 100))
      assertEquals(service.received.map((mail) => mail.to), ['ada@example.com'])
    },
  )
})

Deno.test('mail: a mail service that refuses does not fail the request, and nothing it was sent is logged', async () => {
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args) => void logged.push(args)
  try {
    const dir = Deno.makeTempDirSync({ prefix: 'khatm-mail-' })
    const service = new FakeMailService()
    service.status = 500
    const source = fakeSource({
      ...secretValues(`${dir}/auth.db`),
      MAIL_WEBHOOK_URL: service.url,
      MAIL_WEBHOOK_SECRET: SHARED,
    })
    const manifest = resolvedSqlite({
      hooks: [{
        name: 'email.webhook',
        params: {
          url: { env: 'MAIL_WEBHOOK_URL' },
          secret: { env: 'MAIL_WEBHOOK_SECRET' },
        },
      }],
    })
    await runMigrations(manifest, source)
    const { auth, close } = createAuth(manifest, source)
    try {
      await post(auth, '/sign-up/email', {
        email: 'ada@example.com',
        password: PASSWORD,
        name: 'Ada',
      })
      const asked = await post(auth, '/request-password-reset', {
        email: 'ada@example.com',
        redirectTo: `${BASE_URL}/login`,
      })
      assertEquals(asked.status, 200)
      const { url } = await service.next()
      await new Promise((resolve) => setTimeout(resolve, 100))

      const failure = logged.find((line) =>
        String(line[0]).startsWith('mail.failed')
      )
      assert(failure, 'the failure is reported')
      assertEquals(failure[0], 'mail.failed kind=reset-password')
      assert(
        !JSON.stringify(logged.flat().map(String)).includes(
          new URL(url).pathname.split('/').at(-1)!,
        ),
        'the token is not in the log',
      )
    } finally {
      await close()
      await service.close()
      Deno.removeSync(dir, { recursive: true })
    }
  } finally {
    console.error = original
  }
})

Deno.test('mail: an instance with no mail capability sends nothing and is built as before', async () => {
  await withInstance({ hooks: [] }, async ({ auth, service }) => {
    await signUp(auth, 'ada@example.com')
    await post(auth, '/request-password-reset', {
      email: 'ada@example.com',
      redirectTo: `${BASE_URL}/login`,
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assertEquals(service.received, [])
  })
})

Deno.test('createAuth: a capability the worker has no code for is refused', () => {
  const manifest = resolvedSqlite()
  const withUnknown: PlacedManifest = {
    ...manifest,
    auth: {
      ...manifest.auth,
      hooks: [{ name: 'email.carrier-pigeon', params: {} }],
    },
  }
  assertThrows(
    () => createAuth(withUnknown, fakeSource(secretValues('/tmp/x.db'))),
    UnknownCapabilityError,
  )
})
