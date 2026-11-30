import { assert, assertEquals } from '@std/assert'
import { defaultRegistry } from '@khatm/registry'
import { parseManifest, Placement } from '@khatm/spec'
import { type Auth, createAuth } from './create-auth.ts'
import { runMigrations } from './migrations.ts'
import {
  BASE_URL,
  fakeSource,
  secretValues,
  sessionOf,
} from './test-support.ts'

const PASSWORD = 'a-long-enough-password'

/** An authenticator app: it holds the secret from the setup link and says the code for a moment (RFC 6238, SHA-1, 30 seconds, 6 digits). */
class Authenticator {
  private readonly key: Promise<CryptoKey>

  constructor(setupLink: string) {
    const secret = new URL(setupLink).searchParams.get('secret')!
    this.key = crypto.subtle.importKey(
      'raw',
      Authenticator.fromBase32(secret),
      { name: 'HMAC', hash: 'SHA-1' },
      false,
      ['sign'],
    )
  }

  async code(at = Date.now()): Promise<string> {
    const counter = new DataView(new ArrayBuffer(8))
    counter.setBigUint64(0, BigInt(Math.floor(at / 1000 / 30)))
    const mac = new Uint8Array(
      await crypto.subtle.sign('HMAC', await this.key, counter.buffer),
    )
    const offset = mac[mac.length - 1] & 0xf
    const value = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) |
      (mac[offset + 2] << 8) | mac[offset + 3]
    return String(value % 1_000_000).padStart(6, '0')
  }

  private static fromBase32(text: string): Uint8Array<ArrayBuffer> {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
    let bits = ''
    for (const letter of text.replace(/=+$/, '').toUpperCase()) {
      bits += alphabet.indexOf(letter).toString(2).padStart(5, '0')
    }
    const bytes: number[] = []
    for (let i = 0; i + 8 <= bits.length; i += 8) {
      bytes.push(parseInt(bits.slice(i, i + 8), 2))
    }
    return new Uint8Array(bytes) as Uint8Array<ArrayBuffer>
  }
}

function headless(overrides: Record<string, unknown> = {}) {
  const registry = defaultRegistry()
  return registry.place(
    registry.resolve(parseManifest({
      auth: {
        baseURL: BASE_URL,
        secrets: [{ version: 1, value: { env: 'AUTH_SECRET_1' } }],
        database: { dialect: 'sqlite', url: { env: 'DATABASE' } },
        emailAndPassword: { enabled: true },
        plugins: [{ kind: 'two-factor', options: { issuer: 'Clinic' } }],
        applications: [{
          kind: 'first-party',
          id: 'dashboard',
          origin: 'http://localhost:3000',
        }],
        session: {
          introspectionURL: 'http://localhost:4100/api/auth/get-session',
          issuer: 'test',
          claims: ['email', 'twoFactorEnabled'],
        },
        ...overrides,
      },
      branding: { pages: 'headless' },
    })),
    new Placement(() => undefined),
  )
}

async function withTwoFactor(use: (auth: Auth) => Promise<void>) {
  const dir = Deno.makeTempDirSync({ prefix: 'khatm-2fa-' })
  const source = fakeSource(secretValues(`${dir}/auth.db`))
  await runMigrations(headless(), source)
  const { auth, close } = createAuth(headless(), source, { quiet: true })
  try {
    await use(auth)
  } finally {
    await close()
    Deno.removeSync(dir, { recursive: true })
  }
}

function post(
  auth: Auth,
  path: string,
  body: unknown,
  cookie = '',
): Promise<Response> {
  return auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL, cookie },
      body: JSON.stringify(body),
    }),
  )
}

const cookieOf = (response: Response) =>
  response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')

Deno.test('two-factor: once enabled, a password is not enough, and a code from the authenticator completes the sign-in', async () => {
  await withTwoFactor(async (auth) => {
    const registered = await post(auth, '/sign-up/email', {
      email: 'ada@example.com',
      password: PASSWORD,
      name: 'Ada',
    })
    const session = cookieOf(registered)

    const enabled = await post(auth, '/two-factor/enable', {
      password: PASSWORD,
    }, session)
    assertEquals(enabled.status, 200)
    const { totpURI, backupCodes } = await enabled.json()
    assert(
      totpURI.includes('Clinic'),
      'the app lists the account by the issuer',
    )
    assertEquals(backupCodes.length > 0, true)
    const app = new Authenticator(totpURI)

    const confirmed = await post(auth, '/two-factor/verify-totp', {
      code: await app.code(),
    }, session)
    assertEquals(confirmed.status, 200)

    // A new sign-in with the password alone gets no session, only the way to a second step.
    const first = await post(auth, '/sign-in/email', {
      email: 'ada@example.com',
      password: PASSWORD,
    })
    assertEquals(first.status, 200)
    assertEquals((await first.json()).twoFactorRedirect, true)
    const pending = cookieOf(first)
    assertEquals(
      (await sessionOf(auth, pending)) === null,
      true,
      'the password alone signs nobody in',
    )

    const wrong = await post(auth, '/two-factor/verify-totp', {
      code: '000000',
    }, pending)
    assert(wrong.status >= 400)
    assertEquals(cookieOf(wrong).includes('session_token'), false)

    const second = await post(auth, '/two-factor/verify-totp', {
      code: await app.code(),
    }, pending)
    assertEquals(second.status, 200)
    assertEquals(
      (await sessionOf(auth, cookieOf(second)))?.user.email,
      'ada@example.com',
    )
  })
})

Deno.test('two-factor: a person who has not turned it on signs in with a password as before', async () => {
  await withTwoFactor(async (auth) => {
    await post(auth, '/sign-up/email', {
      email: 'grace@example.com',
      password: PASSWORD,
      name: 'Grace',
    })
    const signedIn = await post(auth, '/sign-in/email', {
      email: 'grace@example.com',
      password: PASSWORD,
    })
    assertEquals(signedIn.status, 200)
    assertEquals(
      (await sessionOf(auth, cookieOf(signedIn)))?.user.email,
      'grace@example.com',
    )
  })
})

Deno.test('two-factor: turning it on needs the password, so a stolen session cannot do it', async () => {
  await withTwoFactor(async (auth) => {
    const registered = await post(auth, '/sign-up/email', {
      email: 'ada@example.com',
      password: PASSWORD,
      name: 'Ada',
    })
    const session = cookieOf(registered)
    const refused = await post(auth, '/two-factor/enable', {
      password: 'not-the-password!',
    }, session)
    assert(refused.status >= 400)
    const missing = await post(auth, '/two-factor/enable', {}, session)
    assert(missing.status >= 400)
  })
})
