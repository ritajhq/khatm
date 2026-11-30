import { assert, assertEquals, assertRejects } from '@std/assert'
import { type Mail, MailNotSentError } from './mail.ts'
import { WebhookMailer } from './webhook-mailer.ts'
import { WebhookSignature } from './webhook-signature.ts'

const NOW = new Date('2026-11-30T10:00:00Z')
const URL_OF_SERVICE = 'http://mail.internal/send'
const MAIL: Mail = {
  kind: 'reset-password',
  to: 'ada@example.com',
  url: 'https://auth.test/reset?token=SECRETTOKEN',
  expiresInSeconds: 3600,
  locale: 'it',
  service: 'Clinic',
}

interface Seen {
  url: string
  init: RequestInit
}

function mailer(answer: () => Response | Promise<Response>, seen: Seen[] = []) {
  return new WebhookMailer({
    url: URL_OF_SERVICE,
    secret: 'shared',
    now: () => NOW,
    fetch: (url, init) => {
      seen.push({ url: String(url), init: init! })
      return Promise.resolve(answer())
    },
  })
}

Deno.test('WebhookMailer: posts the mail as signed JSON', async () => {
  const seen: Seen[] = []
  await mailer(() => new Response(null, { status: 204 }), seen).send(MAIL)

  assertEquals(seen.length, 1)
  assertEquals(seen[0].url, URL_OF_SERVICE)
  assertEquals(seen[0].init.method, 'POST')
  const body = String(seen[0].init.body)
  const { id, ...sent } = JSON.parse(body)
  assert(typeof id === 'string' && id.length > 0)
  assertEquals(sent, {
    kind: 'reset-password',
    to: 'ada@example.com',
    url: MAIL.url,
    expiresInSeconds: 3600,
    locale: 'it',
    service: 'Clinic',
  })
  const headers = new Headers(seen[0].init.headers)
  assertEquals(headers.get('content-type'), 'application/json')
  assert(await new WebhookSignature('shared').accepts(headers, body, NOW))
})

Deno.test('WebhookMailer: every send has its own id, for the consumer to deduplicate on', async () => {
  const seen: Seen[] = []
  const send = mailer(() => new Response(null, { status: 200 }), seen)
  await send.send(MAIL)
  await send.send(MAIL)
  const ids = seen.map((s) => JSON.parse(String(s.init.body)).id)
  assert(ids[0] !== ids[1])
})

Deno.test('WebhookMailer: a refusal is an error that does not repeat the mail', async () => {
  const error = await assertRejects(
    () => mailer(() => new Response('no', { status: 503 })).send(MAIL),
    MailNotSentError,
  )
  assertEquals(error.message, 'The mail service answered 503')
  assert(!error.message.includes('SECRETTOKEN'))
})

Deno.test('WebhookMailer: no answer is an error too', async () => {
  const error = await assertRejects(
    () =>
      mailer(() => Promise.reject(new Error('connection refused')) as never)
        .send(MAIL),
    MailNotSentError,
  )
  assertEquals(error.message, 'The mail service did not answer')
})

Deno.test('WebhookMailer: a service that is slow past the timeout is given up on', async () => {
  const slow = new WebhookMailer({
    url: URL_OF_SERVICE,
    secret: 'shared',
    timeoutMs: 20,
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () =>
          reject(init!.signal!.reason))
      }),
  })
  await assertRejects(() => slow.send(MAIL), MailNotSentError)
})

Deno.test('WebhookMailer: a redirect is not followed', async () => {
  const seen: Seen[] = []
  await mailer(() => new Response(null, { status: 200 }), seen).send(MAIL)
  assertEquals(seen[0].init.redirect, 'error')
})

Deno.test('WebhookMailer: a sign-in code is posted as `code`, with no `url`', async () => {
  const seen: Seen[] = []
  await mailer(() => new Response(null, { status: 200 }), seen).send({
    kind: 'sign-in-code',
    to: 'ada@example.com',
    code: '482913',
    expiresInSeconds: 300,
  })
  const { id: _id, ...sent } = JSON.parse(String(seen[0].init.body))
  assertEquals(sent, {
    kind: 'sign-in-code',
    to: 'ada@example.com',
    code: '482913',
    expiresInSeconds: 300,
  })
})
