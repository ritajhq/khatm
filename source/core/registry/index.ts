export {
  fromAdministration,
  fromApplications,
  fromCookieDomain,
  fromCookiePrefix,
  fromOAuthApplications,
} from './derivations.ts'
export type {
  CapabilityDefinition,
  CapabilitySlot,
} from './capability-definition.ts'
export { admitWebhook, emailSmtp, emailWebhook } from './capabilities.ts'
export type { PluginDefinition } from './plugin-definition.ts'
export {
  admin,
  CORE_USER_FIELDS,
  emailOtp,
  jwt,
  magicLink,
  OAUTH_SCOPES,
  oauthProvider,
  passkey,
  twoFactor,
  username,
} from './plugins.ts'
export {
  defaultRegistry,
  Registry,
  UnresolvableManifestError,
} from './registry.ts'

/** Bumped when the registry's schemas change shape, so a bundle's lock says what wrote it. */
export const REGISTRY_SCHEMA_VERSION = 1
export { type FormField, formFields } from './form.ts'
