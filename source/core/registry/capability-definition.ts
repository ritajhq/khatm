import type { z } from 'zod'

/**
 * What a capability fills. A slot is a callback Better Auth would otherwise
 * take as code; at most one capability fills each.
 */
export type CapabilitySlot = 'mail' | 'admission'

/**
 * What the registry knows about one capability: the name an operator writes
 * in `auth.hooks`, the slot it fills and the parameters it takes. The code
 * that does the work belongs to the worker, which is where `better-auth` is
 * imported.
 */
export interface CapabilityDefinition {
  readonly name: string
  readonly slot: CapabilitySlot
  /** Validates the parameters an operator writes. */
  readonly params: z.ZodType
}
