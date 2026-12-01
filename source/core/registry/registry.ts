import {
  type Derivation,
  digestOf,
  type Manifest,
  type ManifestDigest,
  type PlacedManifest,
  type Placement,
  resolve,
  type ResolvedManifest,
  SignUp,
} from '@khatm/spec'
import {
  fromAdministration,
  fromApplications,
  fromCookieDomain,
  fromCookiePrefix,
  fromOAuthApplications,
} from './derivations.ts'
import type { CapabilityDefinition } from './capability-definition.ts'
import { admitWebhook, emailSmtp, emailWebhook } from './capabilities.ts'
import type { PluginDefinition } from './plugin-definition.ts'
import {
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

/** The plugins a person can sign in with before they have anything else. */
const SIGNS_IN_ALONE = ['email-otp', 'magic-link']

/**
 * The plugins khatm knows how to build and the rules that expand an
 * authored manifest. A manifest is only as valid as the registry it is
 * resolved against, which is why the registry version goes in the lock.
 */
export class Registry {
  private readonly plugins: ReadonlyMap<string, PluginDefinition>
  private readonly capabilities: ReadonlyMap<string, CapabilityDefinition>

  constructor(
    plugins: readonly PluginDefinition[],
    private readonly derivations: readonly Derivation[],
    capabilities: readonly CapabilityDefinition[] = [],
  ) {
    this.plugins = new Map(plugins.map((plugin) => [plugin.kind, plugin]))
    this.capabilities = new Map(
      capabilities.map((capability) => [capability.name, capability]),
    )
  }

  /** Every plugin kind the registry knows, in name order. */
  list(): PluginDefinition[] {
    return [...this.plugins.values()].sort((a, b) =>
      a.kind.localeCompare(b.kind)
    )
  }

  plugin(kind: string): PluginDefinition | undefined {
    return this.plugins.get(kind)
  }

  /** Every capability the registry knows, in name order. */
  listCapabilities(): CapabilityDefinition[] {
    return [...this.capabilities.values()].sort((a, b) =>
      a.name.localeCompare(b.name)
    )
  }

  capability(name: string): CapabilityDefinition | undefined {
    return this.capabilities.get(name)
  }

  /**
   * Expands the manifest and checks it against the registry: known plugin
   * kinds with valid options, known capabilities with valid parameters, each
   * slot filled once and every feature that needs a slot filled, and claims
   * that some installed plugin provides.
   */
  resolve(manifest: Manifest): ResolvedManifest {
    const problems: string[] = []

    for (const [index, spec] of manifest.auth.plugins.entries()) {
      const definition = this.plugins.get(spec.kind)
      const path = `auth.plugins.${index}`
      if (definition === undefined) {
        problems.push(`${path}: Unknown plugin "${spec.kind}"`)
        continue
      }
      if (!definition.authorable) {
        problems.push(
          `${path}: "${spec.kind}" is derived by khatm and can't be written by hand`,
        )
        continue
      }
      const options = definition.options.safeParse(spec.options)
      if (!options.success) {
        for (const issue of options.error.issues) {
          problems.push(
            `${[path, 'options', ...issue.path].join('.')}: ${issue.message}`,
          )
        }
      }
    }
    problems.push(...this.capabilityProblems(manifest))
    for (const [index, app] of manifest.auth.applications.entries()) {
      if (app.kind !== 'oauth') continue
      for (const scope of app.scopes) {
        if (!OAUTH_SCOPES.includes(scope)) {
          problems.push(
            `auth.applications.${index}.scopes: Unknown scope "${scope}"; khatm serves ${
              OAUTH_SCOPES.join(', ')
            }`,
          )
        }
      }
    }
    if (problems.length > 0) throw new UnresolvableManifestError(problems)

    const resolved = resolve(manifest, this.derivations)

    const fields = new Set(CORE_USER_FIELDS)
    for (const kind of this.installedPlugins(resolved)) {
      for (const field of this.plugins.get(kind)?.userFields ?? []) {
        fields.add(field)
      }
    }
    for (const claim of manifest.auth.session.claims) {
      if (!fields.has(claim)) {
        problems.push(
          `auth.session.claims: No installed plugin provides the "${claim}" field`,
        )
      }
    }
    if (problems.length > 0) throw new UnresolvableManifestError(problems)

    return resolved
  }

  /**
   * `resolved` in the deployment `placement` reads from: its references read,
   * and resolved again, so what is derived from them (trusted origins, the
   * landing app, the cookie domain) holds what was read. Throws
   * `UnplaceableManifestError`.
   */
  place(resolved: ResolvedManifest, placement: Placement): PlacedManifest {
    const placed = placement.place({
      auth: resolved.auth,
      branding: resolved.branding,
    })
    return this.resolve(placed) as PlacedManifest
  }

  /** Resolves and hashes in one go: the manifest's identity under this registry. */
  digest(manifest: Manifest): Promise<ManifestDigest> {
    return digestOf(this.resolve(manifest))
  }

  private capabilityProblems(manifest: Manifest): string[] {
    const problems: string[] = []
    const fillers = new Map<string, string>()

    for (const [index, hook] of manifest.auth.hooks.entries()) {
      const path = `auth.hooks.${index}`
      const definition = this.capabilities.get(hook.name)
      if (definition === undefined) {
        problems.push(`${path}: Unknown capability "${hook.name}"`)
        continue
      }
      const params = definition.params.safeParse(hook.params)
      if (!params.success) {
        for (const issue of params.error.issues) {
          problems.push(
            `${[path, 'params', ...issue.path].join('.')}: ${issue.message}`,
          )
        }
      }
      const filler = fillers.get(definition.slot)
      if (filler !== undefined) {
        problems.push(
          `${path}: "${hook.name}" fills the ${definition.slot} slot, which "${filler}" already fills`,
        )
        continue
      }
      fillers.set(definition.slot, hook.name)
    }

    problems.push(...this.pluginProblems(manifest))
    for (const [index, plugin] of manifest.auth.plugins.entries()) {
      for (const slot of this.plugins.get(plugin.kind)?.requires ?? []) {
        if (fillers.has(slot)) continue
        problems.push(
          `auth.plugins.${index}: "${plugin.kind}" needs a capability for the ${slot} slot; add one to auth.hooks, such as email.smtp or email.webhook`,
        )
      }
    }
    problems.push(...this.admissionProblems(manifest, fillers))
    if (
      manifest.auth.emailAndPassword?.requireVerification &&
      !fillers.has('mail')
    ) {
      problems.push(
        'auth.emailAndPassword.requireVerification: Verifying emails takes a capability that sends mail; add one to auth.hooks, such as email.smtp or email.webhook',
      )
    }
    return problems
  }

  /** What a plugin can't be installed beside, and where it can't be installed at all. */
  private pluginProblems(manifest: Manifest): string[] {
    const problems: string[] = []
    const kinds = new Set(manifest.auth.plugins.map((plugin) => plugin.kind))
    for (const [index, plugin] of manifest.auth.plugins.entries()) {
      const definition = this.plugins.get(plugin.kind)
      for (const excluded of definition?.excludes ?? []) {
        if (!kinds.has(excluded.kind)) continue
        problems.push(
          `auth.plugins.${index}: "${plugin.kind}" can't be installed beside "${excluded.kind}": ${excluded.because}`,
        )
      }
      if (
        definition?.needsAnotherWayInBecause !== undefined &&
        !Registry.hasAnotherWayIn(manifest, plugin.kind)
      ) {
        problems.push(
          `auth.plugins.${index}: "${plugin.kind}" can't be the only way to sign in: ${definition.needsAnotherWayInBecause}`,
        )
      }
      if (
        definition?.headlessBecause !== undefined &&
        manifest.branding.pages !== 'headless'
      ) {
        problems.push(
          `auth.plugins.${index}: "${plugin.kind}" needs branding.pages "headless": ${definition.headlessBecause}`,
        )
      }
    }
    return problems
  }

  /** Whether a person can sign in some way other than with `kind`. */
  private static hasAnotherWayIn(manifest: Manifest, kind: string): boolean {
    const { auth } = manifest
    if (auth.emailAndPassword?.enabled) return true
    if (Object.keys(auth.socialProviders ?? {}).length > 0) return true
    return auth.plugins.some((plugin) =>
      plugin.kind !== kind && SIGNS_IN_ALONE.includes(plugin.kind)
    )
  }

  /**
   * `admitted` and the `admission` slot go together. Without the slot nothing
   * decides who is admitted. With it but not the mode, the operator would
   * believe registration is gated while it is open, so that is refused too.
   */
  private admissionProblems(
    manifest: Manifest,
    fillers: ReadonlyMap<string, string>,
  ): string[] {
    const problems: string[] = []
    const mode = SignUp.ModeOf(manifest.auth.signUp)
    const admission = fillers.get('admission')

    if (mode === 'admitted' && admission === undefined) {
      problems.push(
        'auth.signUp.mode: "admitted" needs a capability for the admission slot; add admit.webhook to auth.hooks',
      )
    }
    if (mode === 'admitted' && !manifest.auth.plugins.some(isEmailOtp)) {
      problems.push(
        'auth.signUp.mode: "admitted" registers people by a code sent to their email, which proves they own it; add the email-otp plugin',
      )
    }
    if (mode !== 'admitted' && admission !== undefined) {
      problems.push(
        `auth.hooks: "${admission}" decides who is admitted, but auth.signUp.mode is "${mode}", so nothing asks it; set the mode to "admitted" or remove it`,
      )
    }
    return problems
  }

  private installedPlugins(resolved: ResolvedManifest): string[] {
    const derived = Object.keys(resolved.derived)
      .filter((path) => path.startsWith('plugins.'))
      .map((path) => path.slice('plugins.'.length))
    return [...resolved.auth.plugins.map((plugin) => plugin.kind), ...derived]
  }
}

function isEmailOtp(plugin: { kind: string }): boolean {
  return plugin.kind === 'email-otp'
}

export class UnresolvableManifestError extends Error {
  constructor(readonly problems: string[]) {
    super(
      `Manifest can't be resolved:\n${
        problems.map((p) => `- ${p}`).join('\n')
      }`,
    )
  }
}

/** The first registry: portal's plugins and the derivations they need. */
export function defaultRegistry(): Registry {
  return new Registry(
    [username, emailOtp, magicLink, twoFactor, passkey, admin, jwt, oauthProvider],
    [
      fromApplications,
      fromCookieDomain,
      fromCookiePrefix,
      fromAdministration,
      fromOAuthApplications,
    ],
    [emailSmtp, emailWebhook, admitWebhook],
  )
}
