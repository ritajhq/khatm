import { assertEquals } from '@std/assert'
import { SendCooldown } from './send-cooldown.ts'

Deno.test('SendCooldown: an address may be sent a code again only after the cooldown', () => {
  let now = 1_000_000
  const cooldown = new SendCooldown(30, () => now)
  assertEquals(cooldown.allow('ada@example.com'), true)
  now += 29_000
  assertEquals(cooldown.allow('ada@example.com'), false)
  now += 1_000
  assertEquals(cooldown.allow('ada@example.com'), true)
})

Deno.test('SendCooldown: one address does not hold up another', () => {
  const cooldown = new SendCooldown(30, () => 1_000_000)
  assertEquals(cooldown.allow('ada@example.com'), true)
  assertEquals(cooldown.allow('grace@example.com'), true)
})

Deno.test('SendCooldown: a refused request does not extend the wait', () => {
  let now = 1_000_000
  const cooldown = new SendCooldown(30, () => now)
  cooldown.allow('ada@example.com')
  now += 20_000
  assertEquals(cooldown.allow('ada@example.com'), false)
  now += 10_000
  assertEquals(cooldown.allow('ada@example.com'), true)
})
