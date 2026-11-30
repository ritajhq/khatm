import type { Mail, MailKind } from './mail.ts'

interface Wording {
  subject(service: string | undefined): string
  /** The sentence that comes before the link. */
  lead(service: string | undefined): string
}

const WORDING: Readonly<Record<MailKind, Wording>> = {
  'verify-email': {
    subject: (service) =>
      service ? `Confirm your email for ${service}` : 'Confirm your email',
    lead: (service) =>
      `Follow this link to confirm your email address${
        service ? ` for ${service}` : ''
      }:`,
  },
  'reset-password': {
    subject: (service) =>
      service ? `Reset your ${service} password` : 'Reset your password',
    lead: (service) =>
      `Follow this link to choose a new password${
        service ? ` for ${service}` : ''
      }:`,
  },
}

/** An email khatm writes itself, for the capability that sends through SMTP. English only for now. */
export class MailText {
  readonly subject: string
  readonly text: string
  readonly html: string

  constructor(mail: Mail) {
    const wording = WORDING[mail.kind]
    const lead = wording.lead(mail.service)
    const expiry = MailText.expiry(mail.expiresInSeconds)
    const ignore = "If you didn't ask for this, ignore this email."

    this.subject = wording.subject(mail.service)
    this.text = `${lead}\n\n${mail.url}\n\n${expiry} ${ignore}\n`
    this.html = `<p>${MailText.escape(lead)}</p>
<p><a href="${MailText.escape(mail.url)}">${MailText.escape(mail.url)}</a></p>
<p>${MailText.escape(expiry)} ${MailText.escape(ignore)}</p>
`
  }

  private static expiry(seconds: number): string {
    const minutes = Math.round(seconds / 60)
    if (minutes < 60) return `The link works for ${minutes} minutes.`
    const hours = Math.round(minutes / 60)
    return `The link works for ${hours} ${hours === 1 ? 'hour' : 'hours'}.`
  }

  private static escape(text: string): string {
    return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
  }
}
