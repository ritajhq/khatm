import type { Mail, MailKind } from './mail.ts'

interface Wording {
  subject(service: string | undefined): string
  /** The sentence that comes before the link or the code. */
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
  'sign-in-link': {
    subject: (service) =>
      service ? `Your ${service} sign-in link` : 'Your sign-in link',
    lead: (service) =>
      `Follow this link to sign in${service ? ` to ${service}` : ''}:`,
  },
  'sign-in-code': {
    subject: (service) =>
      service ? `Your ${service} sign-in code` : 'Your sign-in code',
    lead: (service) =>
      `Enter this code to sign in${service ? ` to ${service}` : ''}:`,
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
    const proof = mail.code ?? mail.url ?? ''
    const expiry = MailText.expiry(
      mail.code === undefined ? 'link' : 'code',
      mail.expiresInSeconds,
    )
    const ignore = "If you didn't ask for this, ignore this email."

    this.subject = wording.subject(mail.service)
    this.text = `${lead}\n\n${proof}\n\n${expiry} ${ignore}\n`
    this.html = `<p>${MailText.escape(lead)}</p>
${
      mail.code === undefined
        ? `<p><a href="${MailText.escape(proof)}">${
          MailText.escape(proof)
        }</a></p>`
        : `<p style="font-size:24px;letter-spacing:0.2em"><strong>${
          MailText.escape(proof)
        }</strong></p>`
    }
<p>${MailText.escape(expiry)} ${MailText.escape(ignore)}</p>
`
  }

  private static expiry(what: 'link' | 'code', seconds: number): string {
    const minutes = Math.round(seconds / 60)
    if (minutes < 60) return `The ${what} works for ${minutes} minutes.`
    const hours = Math.round(minutes / 60)
    return `The ${what} works for ${hours} ${hours === 1 ? 'hour' : 'hours'}.`
  }

  private static escape(text: string): string {
    return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
  }
}
