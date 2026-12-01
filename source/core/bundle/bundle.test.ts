import { assertEquals, assertRejects, assertStringIncludes } from '@std/assert'
import { defaultRegistry } from '@khatm/registry'
import { placed, portal } from '@khatm/registry/test-fixtures'
import { createAuth } from '@khatm/auth'
import { digestOf, parseManifest, type ResolvedManifest } from '@khatm/spec'
import {
  buildBundle,
  type BundleInput,
  BundleMismatchError,
  verifyBundle,
} from './bundle.ts'
import { ejectAuth } from './eject.ts'

function authored(overrides: Record<string, unknown> = {}) {
  return {
    auth: {
      baseURL: 'https://auth.example.com',
      secrets: [
        { version: 2, value: { env: 'AUTH_SECRET_2' } },
        { version: 1, value: { env: 'AUTH_SECRET_1' } },
      ],
      database: { dialect: 'sqlite', url: { env: 'DATABASE' } },
      emailAndPassword: { enabled: true },
      plugins: [{ kind: 'username' }],
      applications: [
        {
          kind: 'first-party',
          id: 'dashboard',
          origin: 'https://dashboard.example.com',
        },
      ],
      session: {
        cookieDomain: 'example.com',
        introspectionURL: 'http://auth:4100/api/auth/get-session',
        issuer: 'example',
        claims: ['email', 'username', 'role'],
      },
      ...overrides,
    },
    branding: { tokens: { primary: '#123456' }, messages: {} },
  }
}

const resolve = (input: unknown): ResolvedManifest =>
  defaultRegistry().resolve(parseManifest(input))

async function input(
  overrides: Partial<BundleInput> = {},
  manifest = authored(),
): Promise<BundleInput> {
  const resolved = resolve(manifest)
  return {
    revision: {
      id: 'rev-2',
      manifest: await digestOf(resolved),
      author: 'ali',
      createdAt: new Date('2026-09-29T00:00:00Z'),
    },
    resolved,
    fingerprints: { 'env:AUTH_SECRET_1': 'fp1', 'env:AUTH_SECRET_2': 'fp2' },
    authored: manifest,
    versions: { betterAuth: '1.7.6', registrySchema: 1 },
    ...overrides,
  }
}

Deno.test('buildBundle: the same input gives the same files, and they agree with each other', async () => {
  const a = await buildBundle(await input())
  const b = await buildBundle(await input())
  assertEquals(a, b)
  assertEquals(Object.keys(a), [
    '.env.example',
    'auth.ts',
    'branding/messages.json',
    'branding/tokens.json',
    'lock.json',
    'manifest.authored.json',
    'manifest.json',
    'plan.md',
    'revision.json',
    'secrets.required.json',
  ])
  assertEquals(await verifyBundle(a), [])
  assertEquals(JSON.parse(a['lock.json']).betterAuth, '1.7.6')
  assertEquals(JSON.parse(a['lock.json']).plugins, ['admin', 'username'])
  assertStringIncludes(a['.env.example'], 'AUTH_SECRET_2=')
  assertStringIncludes(a['plan.md'], 'First revision')
})

Deno.test('buildBundle: plan.md says what changed from the parent', async () => {
  const before = await input()
  const changed = authored({
    applications: [
      {
        kind: 'first-party',
        id: 'dashboard',
        origin: 'https://dashboard.example.com',
      },
      { kind: 'first-party', id: 'admin', origin: 'https://admin.example.com' },
    ],
  })
  const bundle = await buildBundle(
    await input({
      revision: {
        ...(await input(undefined, changed)).revision,
        parent: 'rev-1',
      },
      parent: { resolved: before.resolved, fingerprints: before.fingerprints },
    }, changed),
  )
  assertStringIncludes(
    bundle['plan.md'],
    'Changes from revision rev-1 (restart)',
  )
  assertStringIncludes(bundle['plan.md'], 'auth.applications[admin]')
})

Deno.test('verifyBundle: a tampered manifest no longer matches its revision', async () => {
  const bundle = await buildBundle(await input())
  const tampered = {
    ...bundle,
    'manifest.json': bundle['manifest.json'].replace('example', 'evil'),
  }
  assertEquals((await verifyBundle(tampered)).length, 1)
  const { 'lock.json': _, ...withoutLock } = bundle
  assertEquals(await verifyBundle(withoutLock), ['lock.json is missing'])
})

Deno.test('buildBundle: refuses a revision whose manifest digest is not the resolved manifest', async () => {
  const good = await input()
  await assertRejects(
    () =>
      buildBundle({
        ...good,
        revision: { ...good.revision, manifest: `sha256:${'0'.repeat(64)}` },
      }),
    BundleMismatchError,
  )
})

Deno.test('eject: auth.ts is plain Better Auth that builds what khatm would', async () => {
  const bundle = await buildBundle(await input())
  // Inside this package, so the ejected file resolves better-auth from its imports.
  const dir = Deno.makeTempDirSync({ dir: import.meta.dirname })
  const env = {
    AUTH_SECRET_1: 'secret-one-with-plenty-of-entropy-00000001',
    AUTH_SECRET_2: 'secret-two-with-plenty-of-entropy-00000002',
    DATABASE: `${dir}/db.sqlite`,
  }
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value)
  try {
    Deno.writeTextFileSync(`${dir}/auth.ts`, bundle['auth.ts'])
    const { auth: ejected } = await import(`${dir}/auth.ts`)
    const { auth: built, close } = createAuth(
      placed((await input()).resolved),
      {
        env: (n) => env[n as keyof typeof env],
        readFile: Deno.readTextFileSync,
      },
      { quiet: true },
    )
    const summary = (
      options: Record<string, unknown> & {
        baseURL?: unknown
        trustedOrigins?: unknown
        secrets?: unknown
        plugins?: { id: string }[]
        advanced?: { crossSubDomainCookies?: unknown }
      },
    ) => ({
      baseURL: options.baseURL,
      trustedOrigins: options.trustedOrigins,
      secrets: options.secrets,
      plugins: (options.plugins ?? []).map((p: { id: string }) => p.id).sort(),
      cookies: options.advanced?.crossSubDomainCookies,
    })
    assertEquals(summary(ejected.options), summary(built.options))
    assertEquals(ejected.options.secrets[0].version, 2)
    await close()
  } finally {
    for (const name of Object.keys(env)) Deno.env.delete(name)
    Deno.removeSync(dir, { recursive: true })
  }
})

Deno.test('eject: a closed sign-up is ejected as the same refusals, so leaving khatm does not open it', async () => {
  const resolved = resolve(authored({
    signUp: { mode: 'closed' },
    socialProviders: {
      github: {
        clientId: { env: 'GH_ID' },
        clientSecret: { env: 'GH_SECRET' },
      },
    },
  }))
  const dir = Deno.makeTempDirSync({ dir: import.meta.dirname })
  const env = {
    AUTH_SECRET_1: 'secret-one-with-plenty-of-entropy-00000001',
    AUTH_SECRET_2: 'secret-two-with-plenty-of-entropy-00000002',
    DATABASE: `${dir}/db.sqlite`,
    GH_ID: 'github-id',
    GH_SECRET: 'github-secret',
  }
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value)
  try {
    Deno.writeTextFileSync(
      `${dir}/auth.ts`,
      ejectAuth(resolved, { revision: 'r1', manifest: 'm1' }),
    )
    const { auth: ejected } = await import(`${dir}/auth.ts`)
    assertEquals(ejected.options.emailAndPassword.disableSignUp, true)
    assertEquals(ejected.options.socialProviders.github.disableSignUp, true)

    const before = ejected.options.databaseHooks.user.create.before
    const error = (status: string, body: unknown) => ({ status, body })
    // Nothing is refused outside a request, or for the operator's own creation.
    await before({}, undefined)
    await before({}, { path: '/admin/create-user', error })
    let refusal: unknown
    try {
      await before({}, { path: '/sign-in/social', error })
    } catch (thrown) {
      refusal = thrown
    }
    assertEquals(refusal, {
      status: 'FORBIDDEN',
      body: { message: 'Sign-up is closed', code: 'SIGN_UP_CLOSED' },
    })
  } finally {
    for (const name of Object.keys(env)) Deno.env.delete(name)
    Deno.removeSync(dir, { recursive: true })
  }
})

Deno.test('eject: a code sign-in is ejected as plain Better Auth that stores codes hashed, keeps sign-up closed and refuses to send until the person who ejected writes the sender', async () => {
  const resolved = resolve(authored({
    signUp: { mode: 'closed' },
    hooks: [{
      name: 'email.smtp',
      params: { host: 'mail.internal', from: 'hi@example.com' },
    }],
    plugins: [
      { kind: 'username' },
      { kind: 'email-otp', options: { otpLength: 8, expiresInSeconds: 600 } },
    ],
  }))
  const dir = Deno.makeTempDirSync({ dir: import.meta.dirname })
  const env = {
    AUTH_SECRET_1: 'secret-one-with-plenty-of-entropy-00000001',
    AUTH_SECRET_2: 'secret-two-with-plenty-of-entropy-00000002',
    DATABASE: `${dir}/db.sqlite`,
  }
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value)
  try {
    const code = ejectAuth(resolved, { revision: 'r1', manifest: 'm1' })
    assertStringIncludes(code, 'emailOTP')
    Deno.writeTextFileSync(`${dir}/auth.ts`, code)
    const { auth: ejected } = await import(`${dir}/auth.ts`)

    const ids = ejected.options.plugins.map((p: { id: string }) => p.id)
    assertEquals(ids.includes('email-otp'), true)
    const plugin = ejected.options.plugins.find((p: { id: string }) =>
      p.id === 'email-otp'
    )
    assertEquals(plugin.options.storeOTP, 'hashed')
    assertEquals(plugin.options.disableSignUp, true)
    assertEquals(plugin.options.otpLength, 8)
    assertEquals(plugin.options.expiresIn, 600)
    await assertRejects(() => plugin.options.sendVerificationOTP())
  } finally {
    for (const name of Object.keys(env)) Deno.env.delete(name)
    Deno.removeSync(dir, { recursive: true })
  }
})

Deno.test('eject: a link sign-in is ejected as plain Better Auth that stores tokens hashed, keeps sign-up closed and refuses to send until the sender is written, and two-factor is ejected as itself', async () => {
  const resolved = resolve(authored({
    signUp: { mode: 'closed' },
    hooks: [{
      name: 'email.smtp',
      params: { host: 'mail.internal', from: 'hi@example.com' },
    }],
    plugins: [
      { kind: 'username' },
      { kind: 'magic-link', options: { expiresInSeconds: 600 } },
    ],
  }))
  const dir = Deno.makeTempDirSync({ dir: import.meta.dirname })
  const env = {
    AUTH_SECRET_1: 'secret-one-with-plenty-of-entropy-00000001',
    AUTH_SECRET_2: 'secret-two-with-plenty-of-entropy-00000002',
    DATABASE: `${dir}/db.sqlite`,
  }
  for (const [name, value] of Object.entries(env)) Deno.env.set(name, value)
  try {
    Deno.writeTextFileSync(
      `${dir}/auth.ts`,
      ejectAuth(resolved, { revision: 'r1', manifest: 'm1' }),
    )
    const { auth: ejected } = await import(`${dir}/auth.ts`)
    const plugin = ejected.options.plugins.find((p: { id: string }) =>
      p.id === 'magic-link'
    )
    assertEquals(plugin.options.storeToken, 'hashed')
    assertEquals(plugin.options.disableSignUp, true)
    assertEquals(plugin.options.expiresIn, 600)
    await assertRejects(() => plugin.options.sendMagicLink())
  } finally {
    for (const name of Object.keys(env)) Deno.env.delete(name)
    Deno.removeSync(dir, { recursive: true })
  }

  const withSecondFactor = ejectAuth(
    defaultRegistry().resolve({
      ...parseManifest(
        authored({
          plugins: [{ kind: 'username' }, {
            kind: 'two-factor',
            options: { issuer: 'Clinic' },
          }],
        }),
      ),
      branding: { ...parseManifest(authored()).branding, pages: 'headless' },
    }),
    { revision: 'r1', manifest: 'm1' },
  )
  assertStringIncludes(withSecondFactor, 'twoFactor({"issuer":"Clinic"})')
})

Deno.test('ejectAuth: admitted is ejected as closed, since the admission service has no plain equivalent and nobody registering is the safe side', () => {
  const resolved = defaultRegistry().resolve(parseManifest(authored({
    signUp: { mode: 'admitted' },
    plugins: [{ kind: 'username' }, { kind: 'email-otp' }],
    hooks: [
      {
        name: 'email.smtp',
        params: { host: 'mail.internal', from: 'hi@example.com' },
      },
      {
        name: 'admit.webhook',
        params: { url: 'http://admit.internal/admit', secret: { env: 'S' } },
      },
    ],
  })))
  const code = ejectAuth(resolved, { revision: 'r1', manifest: 'm1' })
  assertStringIncludes(code, 'disableSignUp: true')
  assertStringIncludes(code, 'databaseHooks')
  assertStringIncludes(code, '"disableSignUp":true')
})

Deno.test("ejectAuth: a session policy is ejected as Better Auth's session options, and left out when there is none", () => {
  const header = { revision: 'r1', manifest: 'm1' }
  const withPolicy = ejectAuth(
    resolve(authored({
      sessionPolicy: { expiresInSeconds: 3600, freshAgeSeconds: 600 },
    })),
    header,
  )
  assertStringIncludes(withPolicy, 'session: {"expiresIn":3600,"freshAge":600}')
  assertEquals(
    ejectAuth(resolve(authored()), header).includes('session:'),
    false,
  )
})

Deno.test('ejectAuth: sign-up is left alone unless the manifest closes it', () => {
  const open = ejectAuth(resolve(authored()), {
    revision: 'r1',
    manifest: 'm1',
  })
  assertEquals(open.includes('disableSignUp'), false)
  assertEquals(open.includes('databaseHooks'), false)
})

Deno.test('ejectAuth: what the deployment supplies is read from its environment', () => {
  const resolved = defaultRegistry().resolve(portal({
    baseURL: { env: 'AUTH_BASE_URL' },
    applications: [{
      kind: 'first-party',
      id: 'dashboard',
      origin: { env: 'DASHBOARD_ORIGIN' },
    }],
    session: {
      cookieDomain: { env: 'AUTH_COOKIE_DOMAIN' },
      introspectionURL: 'http://auth:4100/api/auth/get-session',
      issuer: 'portal',
      claims: ['email'],
    },
  }))
  const code = ejectAuth(resolved, { revision: 'r1', manifest: 'm1' })
  assertStringIncludes(code, 'baseURL: Deno.env.get("AUTH_BASE_URL")!,')
  assertStringIncludes(
    code,
    'trustedOrigins: [Deno.env.get("DASHBOARD_ORIGIN")!],',
  )
  assertStringIncludes(
    code,
    'crossSubDomainCookies: {"enabled":true,"domain":Deno.env.get("AUTH_COOKIE_DOMAIN")!}',
  )
})

Deno.test('eject: a passkey comes from its own package, and a remembered session is said to be gone rather than silently kept', () => {
  const resolved = resolve(authored({
    plugins: [{ kind: 'username' }, { kind: 'passkey' }],
    sessionPolicy: { expiresInSeconds: 28_800, rememberedExpiresInSeconds: 2_592_000 },
  }))
  const code = ejectAuth(resolved, { revision: 'r1', manifest: 'm1' })
  assertStringIncludes(code, "import { passkey } from '@better-auth/passkey'")
  assertStringIncludes(code, "username } from 'better-auth/plugins'")
  assertStringIncludes(code, 'passkey()')
  assertStringIncludes(code, '28800')
  assertEquals(code.includes('2592000'.replace(/^/, 'expiresIn')), false)
  assertStringIncludes(code, 'plain Better Auth keeps everyone for expiresIn')
})
