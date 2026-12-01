import { z } from 'zod'

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60

/**
 * How long a session lasts and how long after signing in it still counts as
 * recent. Both are per instance: a service holding health data wants short
 * sessions, while its staff may want long ones. Left out, Better Auth's own
 * defaults (seven days, and a day to be fresh) apply.
 *
 * Guards don't read this, so it isn't part of the session contract.
 */
export const SessionPolicySpec = z.object({
  /** Seconds a session lasts without being used. Better Auth renews it as it is used. */
  expiresInSeconds: z.number().int().min(300).max(ONE_YEAR_SECONDS).optional(),
  /** Seconds after sign-in during which sensitive actions don't ask for a new sign-in. 0 turns freshness off. */
  freshAgeSeconds: z.number().int().min(0).max(ONE_YEAR_SECONDS).optional(),
  /**
   * Seconds a session lasts on a device the person asked to be kept signed in
   * on, renewed as it is used. Without the ask, a session lasts
   * `expiresInSeconds` from sign-in, is never renewed, and ends with the browser.
   * Left out, nobody is asked and every session is renewed as Better Auth does.
   */
  rememberedExpiresInSeconds: z.number().int().min(300).max(ONE_YEAR_SECONDS).optional(),
}).strict().refine(
  (policy) =>
    policy.expiresInSeconds === undefined ||
    policy.freshAgeSeconds === undefined ||
    policy.freshAgeSeconds <= policy.expiresInSeconds,
  {
    path: ['freshAgeSeconds'],
    message: 'A session cannot stay fresh longer than it lasts',
  },
).refine(
  (policy) =>
    policy.rememberedExpiresInSeconds === undefined ||
    (policy.expiresInSeconds !== undefined &&
      policy.rememberedExpiresInSeconds > policy.expiresInSeconds),
  {
    path: ['rememberedExpiresInSeconds'],
    message:
      'A remembered session needs expiresInSeconds for the ones that are not, and must last longer than they do',
  },
)
export type SessionPolicySpec = z.infer<typeof SessionPolicySpec>
