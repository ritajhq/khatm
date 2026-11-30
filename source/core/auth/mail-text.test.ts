import { assert, assertEquals } from '@std/assert'
import type { Mail } from './mail.ts'
import { MailText } from './mail-text.ts'

const MAIL: Mail = {
  kind: 'verify-email',
  to: 'ada@example.com',
  url: 'https://auth.test/verify?token=a&callbackURL=%2F',
  expiresInSeconds: 3600,
  service: 'Clinic',
}

Deno.test('MailText: each kind has its own subject, naming the service', () => {
  assertEquals(new MailText(MAIL).subject, 'Confirm your email for Clinic')
  assertEquals(
    new MailText({ ...MAIL, kind: 'reset-password' }).subject,
    'Reset your Clinic password',
  )
  assertEquals(
    new MailText({ ...MAIL, service: undefined }).subject,
    'Confirm your email',
  )
})

Deno.test('MailText: the link is in both the text and the html, and says how long it works', () => {
  const text = new MailText(MAIL)
  assert(text.text.includes(MAIL.url))
  assert(text.text.includes('The link works for 1 hour.'))
  assert(text.html.includes('token=a&#38;callbackURL=%2F'))
  assert(text.html.includes('The link works for 1 hour.'))
})

Deno.test('MailText: what the html takes from outside is escaped', () => {
  const text = new MailText({ ...MAIL, service: '<b>Clinic</b>' })
  assert(!text.html.includes('<b>'))
  assert(text.html.includes('&#60;b&#62;Clinic'))
})
