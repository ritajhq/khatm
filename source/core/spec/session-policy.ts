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
}).strict().refine(
  (policy) =>
    policy.expiresInSeconds === undefined ||
    policy.freshAgeSeconds === undefined ||
    policy.freshAgeSeconds <= policy.expiresInSeconds,
  {
    path: ['freshAgeSeconds'],
    message: 'A session cannot stay fresh longer than it lasts',
  },
)
export type SessionPolicySpec = z.infer<typeof SessionPolicySpec>
