import type { CapabilityRef } from '@khatm/spec'
import { Admission, WebhookAdmission } from './admission.ts'
import { CapabilityParams } from './capability-params.ts'
import { Mailer } from './mail.ts'
import { SmtpMailer } from './smtp-mailer.ts'
import type { SecretSource } from './secrets.ts'
import { WebhookMailer } from './webhook-mailer.ts'

type MailerFactory = (params: CapabilityParams) => Mailer
type AdmissionFactory = (params: CapabilityParams) => Admission

/**
 * How each registry capability becomes something that works. The registry
 * (`@khatm/registry`) holds what an operator may write for it; this holds
 * what it takes to run it, so `nodemailer` is only imported here.
 */
const MAILERS: Readonly<Record<string, MailerFactory>> = {
  'email.webhook': (params) =>
    new WebhookMailer({
      url: params.text('url'),
      secret: params.text('secret'),
    }),
  'email.smtp': (params) =>
    new SmtpMailer({
      host: params.text('host'),
      port: params.optionalNumber('port'),
      secure: params.optionalFlag('secure'),
      user: params.optionalText('user'),
      password: params.optionalText('password'),
      from: params.text('from'),
    }),
}

const ADMISSIONS: Readonly<Record<string, AdmissionFactory>> = {
  'admit.webhook': (params) =>
    new WebhookAdmission({
      url: params.text('url'),
      secret: params.text('secret'),
    }),
}

export class UnknownCapabilityError extends Error {
  constructor(readonly names: string[]) {
    super(`No capability registry entry for: ${names.join(', ')}`)
  }
}

/** The capabilities a manifest declares, built for this worker. */
export class Capabilities {
  /** The mailer the `mail` slot is filled with, or nothing when no capability fills it. */
  readonly mailer: Mailer | undefined
  /** What the `admission` slot is filled with, or nothing when no capability fills it. */
  readonly admission: Admission | undefined

  constructor(hooks: readonly CapabilityRef[], source: SecretSource) {
    const unknown = hooks.filter((hook) =>
      !(hook.name in MAILERS) && !(hook.name in ADMISSIONS)
    )
    if (unknown.length > 0) {
      throw new UnknownCapabilityError(unknown.map((hook) => hook.name))
    }
    const mail = hooks.find((hook) => hook.name in MAILERS)
    this.mailer = mail === undefined
      ? undefined
      : MAILERS[mail.name](new CapabilityParams(mail.params, source))
    const admission = hooks.find((hook) => hook.name in ADMISSIONS)
    this.admission = admission === undefined
      ? undefined
      : ADMISSIONS[admission.name](
        new CapabilityParams(admission.params, source),
      )
  }
}
