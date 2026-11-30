import { assertEquals } from '@std/assert'
import { betterAuth } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { DatabaseSync } from 'node:sqlite'
import { Administration } from './administration.ts'
import { type Auth, createAuth } from './create-auth.ts'
import { runMigrations } from './migrations.ts'
import { SignUpGate } from './sign-up-gate.ts'
import {
  BASE_URL,
  fakeSource,
  resolvedSqlite,
  secretValues,
  sessionOf,
  signUp,
} from './test-support.ts'

const CLOSED = { signUp: { mode: 'closed' } }
const PASSWORD = 'a-long-enough-password'

/** Runs `use` over a migrated SQLite file, where each call to `open` is a worker built from the manifest. */
async function withDatabase(
  use: (
    open: (overrides?: Record<string, unknown>) => {
      auth: Auth
      close(): Promise<void>
    },
  ) => Promise<void>,
): Promise<void> {
  const dir = Deno.makeTempDirSync({ prefix: 'khatm-sign-up-' })
  const source = fakeSource(secretValues(`${dir}/auth.db`))
  await runMigrations(resolvedSqlite(), source)
  try {
    await use((overrides) =>
      createAuth(resolvedSqlite(overrides), source, { quiet: true })
    )
  } finally {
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

const credentials = (email: string) => ({ email, password: PASSWORD })

Deno.test('sign-up gate: a closed instance refuses a registration over HTTP and makes no user, while existing users sign in', async () => {
  await withDatabase(async (open) => {
    const before = open()
    await signUp(before.auth, 'ada@example.com')
    await before.close()

    const { auth, close } = open(CLOSED)
    try {
      const refused = await post(auth, '/sign-up/email', {
        ...credentials('grace@example.com'),
        name: 'Grace',
      })
      assertEquals(refused.status, 400)
      assertEquals(
        (await refused.json()).code,
        'EMAIL_PASSWORD_SIGN_UP_DISABLED',
      )
      assertEquals(refused.headers.getSetCookie(), [])

      const administration = new Administration(auth)
      await administration.ensureServiceUser()
      const { users } = await administration.list({})
      assertEquals(users.map((user) => user.email), ['ada@example.com'])

      const signedIn = await post(
        auth,
        '/sign-in/email',
        credentials('ada@example.com'),
      )
      assertEquals(signedIn.status, 200)
      const cookie = signedIn.headers.getSetCookie()
        .map((entry) => entry.split(';')[0]).join('; ')
      assertEquals(
        (await sessionOf(auth, cookie))?.user.email,
        'ada@example.com',
      )
    } finally {
      await close()
    }
  })
})

Deno.test('sign-up gate: a manifest that is silent about sign-up, or says open, still lets anyone register', async () => {
  await withDatabase(async (open) => {
    for (
      const [overrides, email] of [
        [{}, 'silent@example.com'],
        [{ signUp: { mode: 'open' } }, 'open@example.com'],
      ] as const
    ) {
      const { auth, close } = open(overrides)
      try {
        const cookie = await signUp(auth, email)
        assertEquals((await sessionOf(auth, cookie))?.user.email, email)
      } finally {
        await close()
      }
    }
  })
})

Deno.test('sign-up gate: in a closed instance the operator still creates users, who then sign in with the password they were given', async () => {
  await withDatabase(async (open) => {
    const { auth, close } = open(CLOSED)
    try {
      // Starting a worker makes the service user outside any request.
      const administration = new Administration(auth)
      await administration.ensureServiceUser()

      const created = await administration.create({
        email: 'operator-made@example.com',
        name: 'Made',
        password: PASSWORD,
      })
      assertEquals(created.email, 'operator-made@example.com')

      const signedIn = await post(
        auth,
        '/sign-in/email',
        credentials('operator-made@example.com'),
      )
      assertEquals(signedIn.status, 200)
      await signedIn.body?.cancel()
    } finally {
      await close()
    }
  })
})

Deno.test('sign-up gate: a closed instance tells every provider not to register anyone and refuses at user creation', async () => {
  await withDatabase((open) => {
    const { auth, close } = open({
      ...CLOSED,
      socialProviders: {
        github: {
          clientId: { env: 'AUTH_SECRET_1' },
          clientSecret: { env: 'AUTH_SECRET_2' },
        },
      },
    })
    const providers = auth.options.socialProviders as Record<
      string,
      { disableSignUp?: boolean }
    >
    assertEquals(providers.github.disableSignUp, true)
    assertEquals(
      typeof auth.options.databaseHooks?.user?.create?.before,
      'function',
    )
    return close()
  })
})

/**
 * Better Auth 1.7.6 reads a provider's `disableSignUp` when the browser comes
 * back from the provider, but not when a provider's ID token is posted to
 * `/sign-in/social`: the user is made all the same. The provider here accepts
 * any token, standing in for one the provider really signed.
 */
async function idTokenAuth(gate: SignUpGate, closed: boolean) {
  const database = new DatabaseSync(':memory:')
  const auth = betterAuth({
    baseURL: BASE_URL,
    secret: 'a-secret-with-plenty-of-entropy-for-this-test',
    database: database as never,
    socialProviders: {
      google: {
        ...gate.socialProvider({ clientId: 'id', clientSecret: 'secret' }),
        verifyIdToken: () => Promise.resolve(true),
        getUserInfo: () =>
          Promise.resolve({
            user: {
              email: 'stranger@example.com',
              name: 'Stranger',
              emailVerified: true,
            },
            data: { sub: 'subject-1' } as never,
          }),
      },
    },
    databaseHooks: closed ? gate.databaseHooks() : undefined,
    logger: { disabled: true },
  })
  await (await getMigrations(auth.options)).runMigrations()
  const registered = async () =>
    !!(await (await auth.$context).internalAdapter.findUserByEmail(
      'stranger@example.com',
    ))
  const postIdToken = () =>
    auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: BASE_URL },
        body: JSON.stringify({
          provider: 'google',
          idToken: { token: 'signed-by-the-provider' },
        }),
      }),
    )
  return { registered, postIdToken, close: () => database.close() }
}

Deno.test("sign-up gate: Better Auth's own switch misses a provider's ID token, so a closed instance refuses it where users are created", async () => {
  const gate = new SignUpGate({ mode: 'closed' })

  // What Better Auth does with the provider switch alone. If this ever
  // starts refusing, the refusal at creation is no longer needed.
  const switchOnly = await idTokenAuth(gate, false)
  const slipped = await switchOnly.postIdToken()
  assertEquals(slipped.status, 200)
  await slipped.body?.cancel()
  assertEquals(await switchOnly.registered(), true)
  switchOnly.close()

  const closed = await idTokenAuth(gate, true)
  const refused = await closed.postIdToken()
  assertEquals(refused.status, 403)
  assertEquals((await refused.json()).code, 'SIGN_UP_CLOSED')
  assertEquals(await closed.registered(), false)
  closed.close()
})

Deno.test('sign-up gate: an open gate changes nothing about how Better Auth is built', () => {
  const gate = new SignUpGate(undefined)
  const email = { enabled: true, requireEmailVerification: false }
  const provider = { clientId: 'id', clientSecret: 'secret' }
  assertEquals(gate.emailAndPassword(email), email)
  assertEquals(gate.socialProvider(provider), provider)
  assertEquals(gate.databaseHooks(), undefined)
  assertEquals(new SignUpGate({ mode: 'open' }).databaseHooks(), undefined)
})

Deno.test('sign-up gate: an admitted instance creates a user by a followed link only for an address the service admits, and by nothing else', async () => {
  const admits = new Set(['ada@example.com'])
  const gate = new SignUpGate(
    { mode: 'admitted' },
    { admits: (email: string) => Promise.resolve(admits.has(email)) },
  )
  const before = gate.databaseHooks()!.user!.create!.before!
  const error = (status: string, body: unknown) => ({ status, body })
  const create = (email: string, path: string) =>
    before({ email } as never, { path, error } as never)

  await create('ada@example.com', '/magic-link/verify')
  await create('ada@example.com', '/sign-in/email-otp')
  for (
    const [email, path] of [
      ['stranger@example.com', '/magic-link/verify'],
      ['stranger@example.com', '/sign-in/email-otp'],
      ['ada@example.com', '/sign-in/social'],
      ['ada@example.com', '/sign-up/email'],
    ]
  ) {
    let refusal: unknown
    try {
      await create(email, path)
    } catch (thrown) {
      refusal = thrown
    }
    assertEquals(
      (refusal as { status: string })?.status,
      'FORBIDDEN',
      `${email} by ${path}`,
    )
  }
})
