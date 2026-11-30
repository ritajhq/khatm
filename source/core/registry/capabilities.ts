import { z } from 'zod'
import { SecretRef } from '@khatm/spec'
import type { CapabilityDefinition } from './capability-definition.ts'

/**
 * A value that is the same wherever the manifest runs, or a reference to the
 * variable or file this deployment supplies it in. References are read when a
 * worker starts and fingerprinted like secrets, so a changed value shows in
 * `plan` without being shown.
 */
function supplied<T extends z.ZodType>(plain: T) {
  return z.union([plain, SecretRef])
}

/**
 * Mail through a service the consumer runs: khatm posts a signed request and
 * the service renders and sends the email, so its wording, languages and
 * provider stay with the consumer.
 */
export const emailWebhook: CapabilityDefinition = {
  name: 'email.webhook',
  slot: 'mail',
  params: z.object({
    url: supplied(z.url()),
    secret: SecretRef,
  }).strict(),
}

/** Mail khatm renders itself and hands to an SMTP server. */
export const emailSmtp: CapabilityDefinition = {
  name: 'email.smtp',
  slot: 'mail',
  params: z.object({
    host: supplied(z.string().min(1)),
    port: supplied(z.number().int().min(1).max(65535)).optional(),
    /** TLS from the first byte (port 465). Left out, the connection upgrades if the server offers it. */
    secure: z.boolean().optional(),
    user: SecretRef.optional(),
    password: SecretRef.optional(),
    /** The sender: an address, or `Name <address>`. */
    from: z.string().min(3),
  }).strict().refine(
    (params) => (params.user === undefined) === (params.password === undefined),
    { message: 'user and password go together' },
  ),
}

/**
 * Who may register, decided by a service the consumer runs. khatm posts the
 * email, signed like `email.webhook`, and registers the person only if the
 * service answers `{ "admitted": true }`. Anything else, including no answer,
 * is no.
 */
export const admitWebhook: CapabilityDefinition = {
  name: 'admit.webhook',
  slot: 'admission',
  params: z.object({
    url: supplied(z.url()),
    secret: SecretRef,
  }).strict(),
}
