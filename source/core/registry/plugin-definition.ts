import type { z } from 'zod'
import type { CapabilitySlot } from './capability-definition.ts'

/**
 * What the registry knows about one Better Auth plugin kind. The factory
 * that builds the real plugin belongs to the worker, which is the only
 * place `better-auth` is imported.
 */
export interface PluginDefinition {
  readonly kind: string
  /** Validates the options an operator writes for this plugin. */
  readonly options: z.ZodType
  /** User fields the plugin adds, which the session contract may expose as claims. */
  readonly userFields: readonly string[]
  /**
   * False for plugins khatm only ever derives, such as `admin`: an operator
   * changes what it derives from instead of writing it.
   */
  readonly authorable: boolean
  /** Slots that must be filled for the plugin to work, such as `mail` for one that emails codes. */
  readonly requires?: readonly CapabilitySlot[]
  /** Plugins it can't be installed beside, each with why: usually because they would let a person around it. */
  readonly excludes?: readonly {
    readonly kind: string
    readonly because: string
  }[]
  /** Set when it only works where the instance's own apps own the pages: the reason the hosted pages can't serve it. */
  readonly headlessBecause?: string
  /** Set when a person can't sign in with it until they have signed in some other way: why it needs another way in. */
  readonly needsAnotherWayInBecause?: string
}
