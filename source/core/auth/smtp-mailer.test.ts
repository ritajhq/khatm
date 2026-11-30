import { assert, assertEquals, assertRejects } from '@std/assert'
import { FakeSmtpServer } from './fake-smtp-server.ts'
import { type Mail, MailNotSentError } from './mail.ts'
import { SmtpMailer } from './smtp-mailer.ts'

const MAIL: Mail = {
  kind: 'verify-email',
  to: 'ada@example.com',
  url: 'https://auth.test/verify?token=abc',
  expiresInSeconds: 3600,
  service: 'Clinic',
}

Deno.test('SmtpMailer: hands the mail to the SMTP server, from the configured sender', async () => {
  const server = new FakeSmtpServer()
  const mailer = new SmtpMailer({
    host: '127.0.0.1',
    port: server.port,
    from: 'Clinic <hello@clinic.test>',
  })
  try {
    await mailer.send(MAIL)
  } finally {
    mailer.close()
    await server.close()
  }

  assertEquals(server.delivered.length, 1)
  const [message] = server.delivered
  assertEquals(message.from, 'hello@clinic.test')
  assertEquals(message.to, ['ada@example.com'])
  assert(message.data.includes('Subject: Confirm your email for Clinic'))
  assert(message.data.includes('https://auth.test/verify?token=abc'))
})

Deno.test('SmtpMailer: a server that is not there is an error that does not repeat the mail', async () => {
  const gone = new FakeSmtpServer()
  const port = gone.port
  await gone.close()
  const mailer = new SmtpMailer({ host: '127.0.0.1', port, from: 'a@b.test' })
  try {
    const error = await assertRejects(() => mailer.send(MAIL), MailNotSentError)
    assert(!error.message.includes('token=abc'))
  } finally {
    mailer.close()
  }
})
