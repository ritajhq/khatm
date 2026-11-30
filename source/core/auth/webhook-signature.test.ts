import { assert, assertEquals } from '@std/assert'
import { WebhookSignature } from './webhook-signature.ts'

const NOW = new Date('2026-11-30T10:00:00Z')
const BODY = '{"kind":"verify-email"}'

async function signed(secret = 'secret', body = BODY, at = NOW) {
  return new Headers(await new WebhookSignature(secret).headers(body, at))
}

Deno.test('WebhookSignature: what is signed with a secret is accepted under it', async () => {
  const headers = await signed()
  assert(await new WebhookSignature('secret').accepts(headers, BODY, NOW))
  assert(headers.get('x-khatm-signature')!.startsWith('sha256='))
  assertEquals(headers.get('x-khatm-timestamp'), String(NOW.getTime() / 1000))
})

Deno.test('WebhookSignature: another secret, another body or no headers is refused', async () => {
  const headers = await signed()
  const receiver = new WebhookSignature('secret')
  assert(!await new WebhookSignature('other').accepts(headers, BODY, NOW))
  assert(!await receiver.accepts(headers, `${BODY} `, NOW))
  assert(!await receiver.accepts(new Headers(), BODY, NOW))
})

Deno.test('WebhookSignature: a captured request does not replay after the tolerance', async () => {
  const headers = await signed()
  const receiver = new WebhookSignature('secret')
  const within = new Date(NOW.getTime() + 4 * 60_000)
  const after = new Date(NOW.getTime() + 6 * 60_000)
  const before = new Date(NOW.getTime() - 6 * 60_000)
  assert(await receiver.accepts(headers, BODY, within))
  assert(!await receiver.accepts(headers, BODY, after))
  assert(!await receiver.accepts(headers, BODY, before))
})

Deno.test('WebhookSignature: a changed timestamp breaks the signature', async () => {
  const headers = await signed()
  headers.set('x-khatm-timestamp', String(NOW.getTime() / 1000 + 1))
  assert(!await new WebhookSignature('secret').accepts(headers, BODY, NOW))
})
