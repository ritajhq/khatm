import { assert, assertEquals, assertMatch } from '@std/assert'
import { DatabaseSync } from 'node:sqlite'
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

const HOOKS = [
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

interface Instance {
  auth: Auth
  mail: FakeMailService
  admission: FakeAdmissionService
  database: string
}

/** A worker with the link plugin on, over a migrated SQLite file. `before` runs on a first, open worker that makes the people who already have accounts. */
async function withLinks(
  overrides: Record<string, unknown>,
  use: (instance: Instance) => Promise<void>,
  before?: (auth: Auth) => Promise<void>,
): Promise<void> {
  const dir = Deno.makeTempDirSync({ prefix: 'khatm-link-' })
  const mail = new FakeMailService()
  const admission = new FakeAdmissionService()
  const database = `${dir}/auth.db`
  const source = fakeSource({
    ...secretValues(database),
    MAIL_WEBHOOK_URL: mail.url,
    MAIL_WEBHOOK_SECRET: SHARED,
    ADMIT_WEBHOOK_URL: admission.url,
    ADMIT_WEBHOOK_SECRET: ADMISSION_SECRET,
  })
  const manifest = (extra: Record<string, unknown>) =>
    resolvedSqlite({
      hooks: [
        HOOKS[0],
        ...((extra.signUp as { mode?: string } | undefined)?.mode === 'admitted'
          ? [HOOKS[1]]
          : []),
      ],
      plugins: [{ kind: 'magic-link' }],
      ...extra,
    })
  await runMigrations(manifest({}), source)
  try {
    if (before) {
      const first = createAuth(manifest({}), source, { quiet: true })
      try {
        await before(first.auth)
      } finally {
        await first.close()
      }
    }
    const created = createAuth(manifest(overrides), source, { quiet: true })
    try {
      await use({ auth: created.auth, mail, admission, database })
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

const askForLink = (auth: Auth, email: string) =>
  post(auth, '/sign-in/magic-link', { email, callbackURL: BASE_URL })

const follow = (auth: Auth, url: string) =>
  auth.handler(new Request(url, { redirect: 'manual' }))

const cookieOf = (response: Response) =>
  response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')

const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

async function users(auth: Auth) {
  const administration = new Administration(auth)
  await administration.ensureServiceUser()
  return (await administration.list({})).users
}

const CLOSED = { signUp: { mode: 'closed' } }
const ADMITTED = {
  signUp: { mode: 'admitted' },
  plugins: [{ kind: 'magic-link' }, { kind: 'email-otp' }],
}

const registerWithPassword = async (auth: Auth) => {
  const response = await post(auth, '/sign-up/email', {
    email: 'ada@example.com',
    password: 'a-long-enough-password',
    name: 'Ada',
  })
  assertEquals(response.status, 200)
}

Deno.test('magic-link: a link goes to the mail service, with no code, and signs the person in with a verified email', async () => {
  await withLinks({}, async ({ auth, mail }) => {
    const asked = await askForLink(auth, 'ada@example.com')
    assertEquals(asked.status, 200)

    const sent = await mail.next()
    assertEquals(sent.kind, 'sign-in-link')
    assertEquals(sent.to, 'ada@example.com')
    assertEquals(sent.code, undefined)
    assertEquals(sent.expiresInSeconds, 300)
    assertMatch(sent.url!, /\/magic-link\/verify\?token=/)

    const followed = await follow(auth, sent.url!)
    assert(followed.status < 400, `the link answered ${followed.status}`)
    assertEquals(
      (await sessionOf(auth, cookieOf(followed)))?.user.email,
      'ada@example.com',
    )
    assertEquals(
      (await users(auth)).map((user) => [user.email, user.emailVerified]),
      [['ada@example.com', true]],
    )
  })
})

Deno.test('magic-link: a link works once, and what is stored is not the token', async () => {
  await withLinks({}, async ({ auth, mail, database }) => {
    await askForLink(auth, 'ada@example.com')
    const { url } = await mail.next()
    const token = new URL(url!).searchParams.get('token')!

    const db = new DatabaseSync(database)
    try {
      const rows = db.prepare('SELECT identifier FROM verification').all() as {
        identifier: string
      }[]
      assert(rows.length > 0)
      for (const row of rows) assert(row.identifier !== token)
    } finally {
      db.close()
    }

    assertEquals(
      (await follow(auth, url!)).headers.getSetCookie().length > 0,
      true,
    )
    const again = await follow(auth, url!)
    assertEquals(again.headers.getSetCookie(), [])
  })
})

Deno.test('magic-link: a closed instance sends a link to a person it has, and answers alike for any other address, sending nothing', async () => {
  await withLinks(CLOSED, async ({ auth, mail }) => {
    const known = await askForLink(auth, 'ada@example.com')
    const unknown = await askForLink(auth, 'stranger@example.com')
    assertEquals(unknown.status, known.status)
    assertEquals(await unknown.json(), await known.json())

    const { url, to } = await mail.next()
    await settle()
    assertEquals([to, mail.received.length], ['ada@example.com', 1])

    const signedIn = await follow(auth, url!)
    assertEquals(
      (await sessionOf(auth, cookieOf(signedIn)))?.user.email,
      'ada@example.com',
    )
    assertEquals((await users(auth)).map((user) => user.email), [
      'ada@example.com',
    ])
  }, registerWithPassword)
})

Deno.test('magic-link: an admitted instance sends a link only to an address the service admits, and following it registers the person', async () => {
  await withLinks(ADMITTED, async ({ auth, mail, admission }) => {
    admission.admitted.add('ada@example.com')
    const admitted = await askForLink(auth, 'ada@example.com')
    const refused = await askForLink(auth, 'stranger@example.com')
    assertEquals(refused.status, admitted.status)
    assertEquals(await refused.json(), await admitted.json())

    const { url, to } = await mail.next()
    await settle()
    assertEquals([to, mail.received.length], ['ada@example.com', 1])

    const followed = await follow(auth, url!)
    assertEquals(
      (await sessionOf(auth, cookieOf(followed)))?.user.email,
      'ada@example.com',
    )
    assertEquals(
      (await users(auth)).map((user) => [user.email, user.emailVerified]),
      [['ada@example.com', true]],
    )
  })
})

Deno.test('magic-link: an address is sent one link per cooldown, whether or not it can sign in', async () => {
  await withLinks({}, async ({ auth, mail }) => {
    assertEquals((await askForLink(auth, 'ada@example.com')).status, 200)
    await mail.next()
    assertEquals((await askForLink(auth, 'ada@example.com')).status, 429)
    assertEquals((await askForLink(auth, 'grace@example.com')).status, 200)
    await settle()
    assertEquals(mail.received.length, 2)
  })
})
