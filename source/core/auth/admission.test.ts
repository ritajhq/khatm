import { assert, assertEquals } from '@std/assert'
import { WebhookAdmission } from './admission.ts'
import {
  ADMISSION_SECRET,
  FakeAdmissionService,
} from './fake-admission-service.ts'
import { WebhookSignature } from './webhook-signature.ts'

async function against(
  use: (
    admission: WebhookAdmission,
    service: FakeAdmissionService,
  ) => Promise<void>,
): Promise<void> {
  const service = new FakeAdmissionService()
  try {
    await use(
      new WebhookAdmission({ url: service.url, secret: ADMISSION_SECRET }),
      service,
    )
  } finally {
    await service.close()
  }
}

Deno.test('WebhookAdmission: admits the emails the service admits, and only them', async () => {
  await against(async (admission, service) => {
    service.admitted.add('ada@example.com')
    assertEquals(await admission.admits('ada@example.com'), true)
    assertEquals(await admission.admits('grace@example.com'), false)
    assertEquals(service.asked, ['ada@example.com', 'grace@example.com'])
  })
})

Deno.test('WebhookAdmission: not being able to tell is no', async () => {
  await against(async (admission, service) => {
    service.admitted.add('ada@example.com')
    service.behaviour = 'down'
    assertEquals(await admission.admits('ada@example.com'), false)
    service.behaviour = 'garbled'
    assertEquals(await admission.admits('ada@example.com'), false)
  })
  const nobody = new WebhookAdmission({
    url: 'http://127.0.0.1:1/admit',
    secret: ADMISSION_SECRET,
  })
  assertEquals(await nobody.admits('ada@example.com'), false)
})

Deno.test('WebhookAdmission: a service with another secret refuses the request, which is no', async () => {
  await against(async (_admission, service) => {
    service.admitted.add('ada@example.com')
    const other = new WebhookAdmission({ url: service.url, secret: 'not-it' })
    assertEquals(await other.admits('ada@example.com'), false)
    assertEquals(service.asked, [])
  })
})

Deno.test('WebhookAdmission: posts only the email, signed, and follows no redirect', async () => {
  const seen: { init: RequestInit }[] = []
  const admission = new WebhookAdmission({
    url: 'http://admit.internal/admit',
    secret: 'shared',
    now: () => new Date('2026-11-30T10:00:00Z'),
    fetch: (_url, init) => {
      seen.push({ init: init! })
      return Promise.resolve(Response.json({ admitted: true }))
    },
  })
  assert(await admission.admits('ada@example.com'))
  const [{ init }] = seen
  assertEquals(JSON.parse(String(init.body)), { email: 'ada@example.com' })
  assertEquals(init.redirect, 'error')
  assert(
    await new WebhookSignature('shared').accepts(
      new Headers(init.headers),
      String(init.body),
      new Date('2026-11-30T10:00:00Z'),
    ),
  )
})

Deno.test('WebhookAdmission: a slow service is given up on', async () => {
  const admission = new WebhookAdmission({
    url: 'http://admit.internal/admit',
    secret: 'shared',
    timeoutMs: 20,
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () =>
          reject(init!.signal!.reason))
      }),
  })
  assertEquals(await admission.admits('ada@example.com'), false)
})
