import nodemailer from 'nodemailer'
import { type Mail, Mailer, MailNotSentError } from './mail.ts'
import { MailText } from './mail-text.ts'

export interface SmtpOptions {
  readonly host: string
  readonly port?: number
  readonly secure?: boolean
  readonly user?: string
  readonly password?: string
  readonly from: string
}

const TIMEOUT_MS = 10_000

/** Mail khatm writes (see `MailText`) and hands to an SMTP server. */
export class SmtpMailer extends Mailer {
  private readonly transport: ReturnType<typeof nodemailer.createTransport>

  constructor(private readonly options: SmtpOptions) {
    super()
    this.transport = nodemailer.createTransport({
      host: options.host,
      port: options.port ?? (options.secure ? 465 : 587),
      secure: options.secure ?? false,
      auth: options.user === undefined
        ? undefined
        : { user: options.user, pass: options.password },
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
    })
  }

  async send(mail: Mail): Promise<void> {
    const text = new MailText(mail)
    try {
      await this.transport.sendMail({
        from: this.options.from,
        to: mail.to,
        subject: text.subject,
        text: text.text,
        html: text.html,
      })
    } catch (error) {
      throw new MailNotSentError('The SMTP server did not take the mail', {
        cause: error,
      })
    }
  }

  close(): void {
    this.transport.close()
  }
}
