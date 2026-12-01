import { assert, assertEquals } from '@std/assert'
import { chromium } from 'playwright-core'
import { defaultRegistry } from '@khatm/registry'
import { parseManifest } from '@khatm/spec'
import { freePort } from '@khatm-libs/supervisor'
import { FakeMailService, SHARED } from '@khatm/auth/fake-mail-service.ts'
import { createRuntime } from './runtime.ts'

const CHROMIUM = Deno.env.get('CHROMIUM') ?? '/opt/pw-browsers/chromium'
const DIST =
  new URL('../../artifacts/login/index.html', import.meta.url).pathname
const WORKER = new URL('../worker/main.ts', import.meta.url).pathname
const WORKER_CONFIG = new URL(
  '../../../.ensemble/ecosystems/deno/deno.json',
  import.meta.url,
).pathname
const available = (() => {
  try {
    Deno.statSync(CHROMIUM)
    Deno.statSync(DIST)
    return true
  } catch {
    return false
  }
})()

// The apps a user may be sent back to. Nothing listens there: the test
// intercepts the navigation and only looks at where it went.
const DASHBOARD = 'http://localhost:3901'
const ADMIN = 'http://localhost:3902'

Deno.test({
  name:
    'hosted pages: sign up, sign in by username, safe return_to, branding, in a real browser',
  ignore: !available,
  fn: async () => {
    const dir = Deno.makeTempDirSync()
    const port = freePort()
    const origin = `http://localhost:${port}`
    const values: Record<string, string> = {
      AUTH_SECRET: 'browser-test-secret-with-plenty-of-entropy-01',
      DATABASE: `${dir}/auth.db`,
    }
    const authored = (
      branding: Record<string, unknown>,
      signUp?: { mode: string },
    ) => ({
      auth: {
        baseURL: origin,
        secrets: [{ version: 1, value: { env: 'AUTH_SECRET' } }],
        database: { dialect: 'sqlite', url: { env: 'DATABASE' } },
        emailAndPassword: { enabled: true },
        ...(signUp === undefined ? {} : { signUp }),
        plugins: [{ kind: 'username' }],
        applications: [
          {
            kind: 'first-party',
            id: 'dashboard',
            origin: DASHBOARD,
            landing: true,
          },
          { kind: 'first-party', id: 'admin', origin: ADMIN },
        ],
        session: {
          introspectionURL: `${origin}/api/auth/get-session`,
          issuer: 'browser',
          claims: ['email', 'username'],
        },
      },
      branding,
    })
    const branding = {
      name: 'Acme',
      tokens: { primary: 'rgb(200, 0, 100)' },
      messages: {
        it: { 'signIn.title': 'Accedi', 'signIn.submit': 'Entra' },
      },
      parts: {
        card: { 'border-radius': '0px' },
        submit: { 'text-transform': 'uppercase' },
      },
      slots: {
        en: {
          legal:
            '<p>By signing in you accept the <a href="https://example.com/terms">terms</a>.</p>',
        },
        it: { legal: '<p>Accedendo accetti i termini.</p>' },
      },
    }
    const resolved = defaultRegistry().resolve(
      parseManifest(authored(branding)),
    )
    const runtime = await createRuntime({
      store: `${dir}/orchestrator.db`,
      artifactsDirectory: `${dir}/artifacts`,
      workerEntry: WORKER,
      workerConfig: WORKER_CONFIG,
      workerEnv: values,
      secrets: { env: (name) => values[name], readFile: Deno.readTextFileSync },
      deployment: { health: { timeoutMs: 20_000, intervalMs: 100 } },
    })
    const server = runtime.proxy.serve({ port, hostname: '127.0.0.1' })
    const browser = await chromium.launch({ executablePath: CHROMIUM })
    try {
      await runtime.deployment.apply(
        await runtime.deployment.plan(resolved),
        { author: 'browser-test' },
      )

      const context = await browser.newContext({ locale: 'en-US' })
      const landed: string[] = []
      await context.route(/localhost:390\d/, (route) => {
        landed.push(route.request().url())
        return route.fulfill({ body: 'landed', contentType: 'text/plain' })
      })
      const page = await context.newPage()
      const problems: string[] = []
      page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
      page.on('pageerror', (e) => problems.push(String(e)))

      // Sign up, and land back on the app that sent us (the admin, not the landing app).
      await page.goto(
        `${origin}/signup?return_to=${encodeURIComponent(`${ADMIN}/users`)}`,
      )
      await page.getByLabel('Name', { exact: true }).fill('Ada Lovelace')
      await page.getByLabel('Username', { exact: true }).fill('ada')
      await page.getByLabel('Email', { exact: true }).fill('ada@example.com')
      await page.getByLabel('Password', { exact: true }).fill(
        'a-long-enough-password',
      )
      await page.getByRole('button', { name: 'Create account' }).click()
      await page.waitForURL(`${ADMIN}/users`)
      assertEquals(landed, [`${ADMIN}/users`])

      const shots = Deno.env.get('KHATM_SCREENSHOTS')
      if (shots) {
        await page.goto(`${origin}/signup`)
        await page.screenshot({ path: `${shots}/sign-up.png` })
      }

      // Sign in with the username; a return_to to a stranger falls back to the landing app.
      const second = await context.newPage()
      await second.goto(
        `${origin}/login?return_to=${
          encodeURIComponent('https://evil.example.com/steal')
        }`,
      )
      assertEquals(await second.locator('h1').textContent(), 'Sign in')
      // The branding token reaches the page as a custom property.
      assertEquals(
        await second.evaluate(
          "getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()",
        ),
        'rgb(200, 0, 100)',
      )
      // Scoped CSS reaches its part, and the legal slot shows sanitized markup.
      assertEquals(
        await second.evaluate(
          `getComputedStyle(document.querySelector('[data-khatm-part="card"]')).borderTopLeftRadius`,
        ),
        '0px',
      )
      assertEquals(
        await second.getByRole('link', { name: 'terms' }).getAttribute('rel'),
        'noopener noreferrer',
      )
      // Sign-up is open, so the sign-in page offers it.
      assertEquals(
        await second.getByRole('link', { name: 'Sign up' }).count(),
        1,
      )
      if (shots) await second.screenshot({ path: `${shots}/sign-in.png` })
      await second.getByLabel('Email or username').fill('ada')
      await second.getByLabel('Password', { exact: true }).fill(
        'wrong-password-entirely',
      )
      await second.getByRole('button', { name: 'Sign in' }).click()
      await second.getByRole('alert').waitFor()
      await second.getByLabel('Password', { exact: true }).fill(
        'a-long-enough-password',
      )
      await second.getByRole('button', { name: 'Sign in' }).click()
      await second.waitForURL(`${DASHBOARD}/`)
      assert(!landed.some((url) => url.includes('evil')))

      // The session cookie the pages set is the one the API reads.
      const session = await context.request.get(
        `${origin}/api/auth/get-session`,
      )
      assertEquals((await session.json()).user.email, 'ada@example.com')

      // Copy comes from the branding when the browser's language has messages.
      const italian = await browser.newContext({ locale: 'it-IT' })
      const it = await italian.newPage()
      await it.goto(`${origin}/login`)
      assertEquals(await it.locator('h1').textContent(), 'Accedi')
      await it.getByRole('button', { name: 'Entra' }).waitFor()
      await it.getByText('Accedendo accetti i termini.').waitFor()
      await italian.close()

      // Closed: no sign-up page or link, no registration over the API, and
      // the people who already have an account still sign in.
      await runtime.deployment.apply(
        await runtime.deployment.plan(
          defaultRegistry().resolve(
            parseManifest(authored(branding, { mode: 'closed' })),
          ),
        ),
        { author: 'browser-test' },
      )
      const shut = await browser.newContext({ locale: 'en-US' })
      await shut.route(/localhost:390\d/, (route) => {
        landed.push(route.request().url())
        return route.fulfill({ body: 'landed', contentType: 'text/plain' })
      })
      const shutPage = await shut.newPage()
      shutPage.on(
        'console',
        (m) => m.type() === 'error' && problems.push(m.text()),
      )
      shutPage.on('pageerror', (e) => problems.push(String(e)))
      const returnTo = encodeURIComponent(`${ADMIN}/users`)
      await shutPage.goto(`${origin}/signup?return_to=${returnTo}`)
      await shutPage.getByLabel('Email or username').waitFor()
      assertEquals(
        new URL(shutPage.url()).pathname + new URL(shutPage.url()).search,
        `/login?return_to=${returnTo}`,
      )
      assertEquals(
        await shutPage.getByRole('link', { name: 'Sign up' }).count(),
        0,
      )
      assertEquals(
        await shutPage.getByLabel('Name', { exact: true }).count(),
        0,
      )
      if (shots) {
        await shutPage.screenshot({ path: `${shots}/sign-in-closed.png` })
      }
      const registration = await shut.request.post(
        `${origin}/api/auth/sign-up/email`,
        {
          headers: { origin },
          data: {
            email: 'stranger@example.com',
            password: 'a-long-enough-password',
            name: 'Stranger',
          },
        },
      )
      assertEquals(registration.status(), 400)
      await shutPage.getByLabel('Email or username').fill('ada')
      await shutPage.getByLabel('Password', { exact: true }).fill(
        'a-long-enough-password',
      )
      await shutPage.getByRole('button', { name: 'Sign in' }).click()
      await shutPage.waitForURL(`${ADMIN}/users`)
      await shut.close()

      // Headless: the API stays, the pages go.
      await runtime.deployment.apply(
        await runtime.deployment.plan(
          defaultRegistry().resolve(
            parseManifest(authored({ ...branding, pages: 'headless' })),
          ),
        ),
        { author: 'browser-test' },
      )
      const gone = await fetch(`${origin}/login`)
      assertEquals(gone.status, 404)
      await gone.body?.cancel()
      const ok = await fetch(`${origin}/api/auth/ok`)
      assertEquals(ok.status, 200)
      await ok.body?.cancel()

      assertEquals(problems, [])
      await context.close()
    } finally {
      await browser.close()
      await server.shutdown()
      await runtime.close()
      Deno.removeSync(dir, { recursive: true })
    }
  },
})

Deno.test({
  name:
    'hosted pages: sign in with a one-time code, in English and Italian, in a real browser',
  ignore: !available,
  fn: async () => {
    const dir = Deno.makeTempDirSync()
    const port = freePort()
    const origin = `http://localhost:${port}`
    const mail = new FakeMailService()
    const values: Record<string, string> = {
      AUTH_SECRET: 'browser-test-secret-with-plenty-of-entropy-01',
      DATABASE: `${dir}/auth.db`,
      MAIL_WEBHOOK_URL: mail.url,
      MAIL_WEBHOOK_SECRET: SHARED,
    }
    const resolved = defaultRegistry().resolve(parseManifest({
      auth: {
        baseURL: origin,
        secrets: [{ version: 1, value: { env: 'AUTH_SECRET' } }],
        database: { dialect: 'sqlite', url: { env: 'DATABASE' } },
        emailAndPassword: { enabled: true },
        plugins: [{ kind: 'email-otp' }],
        hooks: [{
          name: 'email.webhook',
          params: {
            url: { env: 'MAIL_WEBHOOK_URL' },
            secret: { env: 'MAIL_WEBHOOK_SECRET' },
          },
        }],
        applications: [{
          kind: 'first-party',
          id: 'dashboard',
          origin: DASHBOARD,
          landing: true,
        }],
        session: {
          introspectionURL: `${origin}/api/auth/get-session`,
          issuer: 'browser',
          claims: ['email'],
        },
      },
      branding: {
        name: 'Acme',
        messages: {
          it: {
            'signIn.code.use': 'Inviami un codice',
            'signIn.code.send': 'Invia il codice',
          },
        },
      },
    }))
    const runtime = await createRuntime({
      store: `${dir}/orchestrator.db`,
      artifactsDirectory: `${dir}/artifacts`,
      workerEntry: WORKER,
      workerConfig: WORKER_CONFIG,
      workerEnv: values,
      secrets: { env: (name) => values[name], readFile: Deno.readTextFileSync },
      deployment: { health: { timeoutMs: 20_000, intervalMs: 100 } },
    })
    const server = runtime.proxy.serve({ port, hostname: '127.0.0.1' })
    const browser = await chromium.launch({ executablePath: CHROMIUM })
    try {
      await runtime.deployment.apply(
        await runtime.deployment.plan(resolved),
        { author: 'browser-test' },
      )

      const problems: string[] = []
      const open = async (locale: string) => {
        const context = await browser.newContext({ locale })
        await context.route(
          /localhost:390\d/,
          (route) =>
            route.fulfill({ body: 'landed', contentType: 'text/plain' }),
        )
        const page = await context.newPage()
        page.on(
          'console',
          (m) => m.type() === 'error' && problems.push(m.text()),
        )
        page.on('pageerror', (e) => problems.push(String(e)))
        return { context, page }
      }

      // English: the password form first, the code a click away.
      const english = await open('en-US')
      await english.page.goto(`${origin}/login`)
      await english.page.getByRole('button', {
        name: 'Email me a code instead',
      })
        .click()
      await english.page.getByLabel('Email', { exact: true })
        .fill('ada@example.com')
      await english.page.getByRole('button', { name: 'Email me a code' })
        .click()
      await english.page.getByLabel('Code', { exact: true }).waitFor()

      const first = await mail.next()
      assertEquals([first.kind, first.to], ['sign-in-code', 'ada@example.com'])
      assertEquals(first.locale, 'en-US')

      // A wrong code is refused and says so; the right one lands on the app.
      await english.page.getByLabel('Code', { exact: true }).fill(
        first.code === '000000' ? '111111' : '000000',
      )
      await english.page.getByRole('button', { name: 'Sign in' }).click()
      await english.page.getByText('That code did not work').waitFor()
      await english.page.getByLabel('Code', { exact: true }).fill(first.code!)
      await english.page.getByRole('button', { name: 'Sign in' }).click()
      await english.page.waitForURL(`${DASHBOARD}/`)
      await english.context.close()

      // Italian: the branding's words, and the language goes to the mail service.
      const italian = await open('it-IT')
      await italian.page.goto(`${origin}/login`)
      await italian.page.getByRole('button', { name: 'Inviami un codice' })
        .click()
      // The address that was just sent a code is held to the cooldown, and
      // the page says so; another address is not.
      await italian.page.getByLabel('Email', { exact: true })
        .fill('ada@example.com')
      await italian.page.getByRole('button', { name: 'Invia il codice' })
        .click()
      await italian.page.getByText('Too many tries').waitFor()
      await italian.page.getByLabel('Email', { exact: true })
        .fill('grace@example.com')
      await italian.page.getByRole('button', { name: 'Invia il codice' })
        .click()
      await italian.page.getByLabel('Code', { exact: true }).waitFor()
      assertEquals((await mail.next(1)).locale, 'it-IT')
      await italian.context.close()

      // The browser logs the two refusals asked for above: the wrong code, and the second ask.
      assertEquals(problems, [
        'Failed to load resource: the server responded with a status of 400 (Bad Request)',
        'Failed to load resource: the server responded with a status of 429 (Too Many Requests)',
      ])
    } finally {
      await browser.close()
      await server.shutdown()
      await runtime.close()
      await mail.close()
      Deno.removeSync(dir, { recursive: true })
    }
  },
})

Deno.test({
  name:
    'hosted pages: sign in with an emailed link, the password form a click away, in a real browser',
  ignore: !available,
  fn: async () => {
    const dir = Deno.makeTempDirSync()
    const port = freePort()
    const origin = `http://localhost:${port}`
    const mail = new FakeMailService()
    const values: Record<string, string> = {
      AUTH_SECRET: 'browser-test-secret-with-plenty-of-entropy-01',
      DATABASE: `${dir}/auth.db`,
      MAIL_WEBHOOK_URL: mail.url,
      MAIL_WEBHOOK_SECRET: SHARED,
    }
    const resolved = defaultRegistry().resolve(parseManifest({
      auth: {
        baseURL: origin,
        secrets: [{ version: 1, value: { env: 'AUTH_SECRET' } }],
        database: { dialect: 'sqlite', url: { env: 'DATABASE' } },
        emailAndPassword: { enabled: true },
        plugins: [{ kind: 'magic-link' }],
        hooks: [{
          name: 'email.webhook',
          params: {
            url: { env: 'MAIL_WEBHOOK_URL' },
            secret: { env: 'MAIL_WEBHOOK_SECRET' },
          },
        }],
        applications: [{
          kind: 'first-party',
          id: 'dashboard',
          origin: DASHBOARD,
          landing: true,
        }],
        session: {
          introspectionURL: `${origin}/api/auth/get-session`,
          issuer: 'browser',
          claims: ['email'],
        },
      },
      branding: { name: 'Acme' },
    }))
    const runtime = await createRuntime({
      store: `${dir}/orchestrator.db`,
      artifactsDirectory: `${dir}/artifacts`,
      workerEntry: WORKER,
      workerConfig: WORKER_CONFIG,
      workerEnv: values,
      secrets: { env: (name) => values[name], readFile: Deno.readTextFileSync },
      deployment: { health: { timeoutMs: 20_000, intervalMs: 100 } },
    })
    const server = runtime.proxy.serve({ port, hostname: '127.0.0.1' })
    const browser = await chromium.launch({ executablePath: CHROMIUM })
    try {
      await runtime.deployment.apply(
        await runtime.deployment.plan(resolved),
        { author: 'browser-test' },
      )
      const context = await browser.newContext({ locale: 'en-US' })
      await context.route(
        /localhost:390\d/,
        (route) => route.fulfill({ body: 'landed', contentType: 'text/plain' }),
      )
      const page = await context.newPage()
      const problems: string[] = []
      page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
      page.on('pageerror', (e) => problems.push(String(e)))

      // The password form is first; the link is a click away, and the way back too.
      await page.goto(`${origin}/login`)
      await page.getByRole('button', {
        name: 'Email me a sign-in link instead',
      })
        .click()
      await page.getByLabel('Email', { exact: true }).fill('ada@example.com')
      await page.getByRole('button', { name: 'Email me a link' }).click()
      await page.getByText('a link is on its way').waitFor()

      const sent = await mail.next()
      assertEquals([sent.kind, sent.to], ['sign-in-link', 'ada@example.com'])
      assertEquals(sent.code, undefined)

      // Following the link signs the person in and sends them on to the app. The browser's own
      // request is used so the redirect can be read, not followed: nothing listens at the app.
      const followed = await context.request.get(sent.url!, { maxRedirects: 0 })
      assertEquals(followed.status(), 302)
      assertEquals(followed.headers()['location'].startsWith(DASHBOARD), true)
      const session = await (await context.request.get(
        `${origin}/api/auth/get-session`,
      )).json()
      assertEquals(session.user.email, 'ada@example.com')
      assertEquals(session.user.emailVerified, true)

      // And the page comes back to the password form, with the way to the link and back.
      await page.goto(`${origin}/login`)
      await page.getByLabel('Password', { exact: true }).waitFor()
      await page.getByRole('button', {
        name: 'Email me a sign-in link instead',
      })
        .click()
      await page.getByRole('button', { name: 'Use a password instead' }).click()
      await page.getByLabel('Password', { exact: true }).waitFor()

      assertEquals(problems, [])
      await context.close()
    } finally {
      await browser.close()
      await server.shutdown()
      await runtime.close()
      await mail.close()
      Deno.removeSync(dir, { recursive: true })
    }
  },
})

Deno.test({
  name:
    'hosted pages: kept signed in when asked, a passkey offered after a code, and a sign-in with it by one touch, in a real browser',
  ignore: !available,
  fn: async () => {
    const dir = Deno.makeTempDirSync()
    const port = freePort()
    const origin = `http://localhost:${port}`
    const mail = new FakeMailService()
    const values: Record<string, string> = {
      AUTH_SECRET: 'browser-test-secret-with-plenty-of-entropy-01',
      DATABASE: `${dir}/auth.db`,
      MAIL_WEBHOOK_URL: mail.url,
      MAIL_WEBHOOK_SECRET: SHARED,
    }
    const resolved = defaultRegistry().resolve(parseManifest({
      auth: {
        baseURL: origin,
        secrets: [{ version: 1, value: { env: 'AUTH_SECRET' } }],
        database: { dialect: 'sqlite', url: { env: 'DATABASE' } },
        plugins: [{ kind: 'email-otp' }, { kind: 'passkey' }],
        hooks: [{
          name: 'email.webhook',
          params: {
            url: { env: 'MAIL_WEBHOOK_URL' },
            secret: { env: 'MAIL_WEBHOOK_SECRET' },
          },
        }],
        applications: [{
          kind: 'first-party',
          id: 'dashboard',
          origin: DASHBOARD,
          landing: true,
        }],
        session: {
          introspectionURL: `${origin}/api/auth/get-session`,
          issuer: 'browser',
          claims: ['email'],
        },
        sessionPolicy: {
          expiresInSeconds: 28_800,
          rememberedExpiresInSeconds: 2_592_000,
        },
      },
      branding: { name: 'Acme' },
    }))
    const runtime = await createRuntime({
      store: `${dir}/orchestrator.db`,
      artifactsDirectory: `${dir}/artifacts`,
      workerEntry: WORKER,
      workerConfig: WORKER_CONFIG,
      workerEnv: values,
      secrets: { env: (name) => values[name], readFile: Deno.readTextFileSync },
      deployment: { health: { timeoutMs: 20_000, intervalMs: 100 } },
    })
    const server = runtime.proxy.serve({ port, hostname: '127.0.0.1' })
    const browser = await chromium.launch({ executablePath: CHROMIUM })
    try {
      await runtime.deployment.apply(
        await runtime.deployment.plan(resolved),
        { author: 'browser-test' },
      )

      // A device with a fingerprint reader: Chromium's virtual authenticator, which says yes to every touch.
      const device = async () => {
        const context = await browser.newContext({ locale: 'en-US' })
        await context.route(
          /localhost:390\d/,
          (route) => route.fulfill({ body: 'landed', contentType: 'text/plain' }),
        )
        const page = await context.newPage()
        const cdp = await context.newCDPSession(page)
        await cdp.send('WebAuthn.enable')
        await cdp.send('WebAuthn.addVirtualAuthenticator', {
          options: {
            protocol: 'ctap2',
            transport: 'internal',
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        })
        return { context, page }
      }
      const sessionCookie = async (context: { cookies(): Promise<{ name: string; expires: number }[]> }) =>
        (await context.cookies()).find((cookie) => cookie.name.endsWith('session_token'))
      // The mail service keeps every mail; each sign-in reads the one after those already read.
      let read = 0
      const signInByCode = async (page: Awaited<ReturnType<typeof device>>['page'], email: string, remember: boolean) => {
        await page.goto(`${origin}/login`)
        await page.getByLabel('Email', { exact: true }).fill(email)
        await page.getByRole('button', { name: 'Email me a code' }).click()
        await page.getByLabel('Code', { exact: true }).waitFor()
        const { code, to } = await mail.next(read++)
        assertEquals(to, email)
        await page.getByLabel('Code', { exact: true }).fill(code!)
        if (remember) await page.getByLabel('Keep me signed in on this device for 30 days').check()
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      }

      // Kept signed in, then a passkey added on the offer that follows the code.
      const ada = await device()
      await signInByCode(ada.page, 'ada@example.com', true)
      await ada.page.getByText('Sign in faster next time').waitFor()
      await ada.page.getByRole('button', { name: 'Use this device next time' }).click()
      await ada.page.waitForURL(`${DASHBOARD}/`)
      const kept = await sessionCookie(ada.context)
      assert(kept !== undefined && kept.expires > Date.now() / 1000 + 29 * 24 * 3600, 'the session outlives the browser for about thirty days')

      // Signed out, back in by one touch, with no code sent.
      await ada.context.clearCookies()
      await ada.page.goto(`${origin}/login`)
      await ada.page.getByRole('button', { name: 'Sign in with a passkey' }).click()
      await ada.page.waitForURL(`${DASHBOARD}/`)
      assert(await sessionCookie(ada.context) !== undefined)
      await ada.context.close()

      // Not kept, and "not now" is not asked again on the same device.
      const grace = await device()
      await signInByCode(grace.page, 'grace@example.com', false)
      await grace.page.getByRole('button', { name: 'Not now' }).click()
      await grace.page.waitForURL(`${DASHBOARD}/`)
      assertEquals((await sessionCookie(grace.context))?.expires, -1)
      await grace.context.clearCookies()
      await new Promise((resolve) => setTimeout(resolve, 31_000))
      await signInByCode(grace.page, 'grace@example.com', false)
      await grace.page.waitForURL(`${DASHBOARD}/`)
      await grace.context.close()
    } finally {
      await browser.close()
      await server.shutdown()
      await runtime.close()
      await mail.close()
      Deno.removeSync(dir, { recursive: true })
    }
  },
})
