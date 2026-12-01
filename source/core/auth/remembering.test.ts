import { assert, assertEquals } from '@std/assert'
import { type Auth, createAuth } from './create-auth.ts'
import { FakeMailService, SHARED } from './fake-mail-service.ts'
import { runMigrations } from './migrations.ts'
import { REMEMBER_HEADER } from './remembering.ts'
import {
  BASE_URL,
  fakeSource,
  resolvedSqlite,
  secretValues,
} from './test-support.ts'

const EIGHT_HOURS = 8 * 60 * 60
const THIRTY_DAYS = 30 * 24 * 60 * 60

/** A worker that signs people in by code, with sessions of eight hours, or thirty days on a device they ask to be kept on. */
async function withSessions(
  sessionPolicy: Record<string, unknown>,
  use: (auth: Auth, service: FakeMailService) => Promise<void>,
): Promise<void> {
  const dir = Deno.makeTempDirSync({ prefix: 'khatm-remember-' })
  const service = new FakeMailService()
  const database = `${dir}/auth.db`
  const source = fakeSource({
    ...secretValues(database),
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
    plugins: [{ kind: 'email-otp', options: {} }],
    sessionPolicy,
  })
  await runMigrations(manifest, source)
  const created = createAuth(manifest, source, { quiet: true })
  try {
    await use(created.auth, service)
  } finally {
    await created.close()
    await service.close()
    Deno.removeSync(dir, { recursive: true })
  }
}

function post(auth: Auth, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL, ...headers },
      body: JSON.stringify(body),
    }),
  )
}

async function signIn(auth: Auth, service: FakeMailService, remember?: 'true'): Promise<Response> {
  await post(auth, '/email-otp/send-verification-otp', { email: 'ada@example.com', type: 'sign-in' })
  const { code } = await service.next()
  const response = await post(
    auth,
    '/sign-in/email-otp',
    { email: 'ada@example.com', otp: code },
    remember ? { [REMEMBER_HEADER]: remember } : {},
  )
  assertEquals(response.status, 200)
  return response
}

/** The last cookie of a name a response sets, by its attributes. */
function cookie(response: Response, name: string): Record<string, string> | undefined {
  const set = response.headers.getSetCookie().filter((each) => each.split('=')[0].endsWith(name)).at(-1)
  if (!set) return undefined
  return Object.fromEntries(set.split(';').map((part) => {
    const [key, ...value] = part.trim().split('=')
    return [key.toLowerCase(), value.join('=')]
  }))
}

const cookies = (response: Response) => {
  const last = new Map<string, string>()
  for (const set of response.headers.getSetCookie()) {
    const [pair] = set.split(';')
    last.set(pair.split('=')[0], pair)
  }
  return [...last.values()].join('; ')
}

async function session(auth: Auth, cookieHeader: string): Promise<{ expiresAt: string } | undefined> {
  const response = await auth.handler(new Request(`${BASE_URL}/api/auth/get-session`, { headers: { cookie: cookieHeader } }))
  const body = await response.json()
  return body?.session
}

const secondsFromNow = (at: string) => (new Date(at).getTime() - Date.now()) / 1000

Deno.test('remembering: a person who asks to be kept signed in gets a thirty-day session and a cookie that outlives the browser', async () => {
  await withSessions({ expiresInSeconds: EIGHT_HOURS, rememberedExpiresInSeconds: THIRTY_DAYS }, async (auth, service) => {
    const response = await signIn(auth, service, 'true')

    assertEquals(cookie(response, 'session_token')?.['max-age'], String(THIRTY_DAYS))
    assertEquals(cookie(response, 'dont_remember'), undefined)
    const kept = await session(auth, cookies(response))
    assert(Math.abs(secondsFromNow(kept!.expiresAt) - THIRTY_DAYS) < 60)
  })
})

Deno.test('remembering: a person who does not ask gets eight hours, a cookie that ends with the browser, and no renewal', async () => {
  await withSessions({ expiresInSeconds: EIGHT_HOURS, rememberedExpiresInSeconds: THIRTY_DAYS }, async (auth, service) => {
    const response = await signIn(auth, service)

    assertEquals(cookie(response, 'session_token')?.['max-age'], undefined)
    assert(cookie(response, 'dont_remember') !== undefined, 'the session is marked as not to be remembered')
    const kept = await session(auth, cookies(response))
    assert(Math.abs(secondsFromNow(kept!.expiresAt) - EIGHT_HOURS) < 60)

    // Asking who is signed in again does not stretch it to the long length.
    const again = await session(auth, cookies(response))
    assert(Math.abs(secondsFromNow(again!.expiresAt) - EIGHT_HOURS) < 60)
  })
})

Deno.test('remembering: only a plain yes is an ask', async () => {
  await withSessions({ expiresInSeconds: EIGHT_HOURS, rememberedExpiresInSeconds: THIRTY_DAYS }, async (auth, service) => {
    await post(auth, '/email-otp/send-verification-otp', { email: 'ada@example.com', type: 'sign-in' })
    const { code } = await service.next()
    const response = await post(auth, '/sign-in/email-otp', { email: 'ada@example.com', otp: code }, { [REMEMBER_HEADER]: 'yes' })

    assertEquals(cookie(response, 'session_token')?.['max-age'], undefined)
  })
})

Deno.test('remembering: without a remembered length nobody is asked, and sessions are what they were', async () => {
  await withSessions({ expiresInSeconds: EIGHT_HOURS }, async (auth, service) => {
    const response = await signIn(auth, service)

    assertEquals(cookie(response, 'session_token')?.['max-age'], String(EIGHT_HOURS))
    assertEquals(cookie(response, 'dont_remember'), undefined)
  })
})
