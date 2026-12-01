import {
  isEnvRef,
  type ResolvedManifest,
  type SecretRef,
  SignUp,
} from '@khatm/spec'

function literal(value: unknown): string {
  return JSON.stringify(value)
}

/**
 * `value` as code, written like JSON, except that a value the deployment
 * supplies is read from its environment, as Better Auth would be given it.
 * Recursive: the value is a tree.
 */
function placeable(value: unknown): string {
  if (isEnvRef(value)) return `Deno.env.get(${literal(value.env)})!`
  if (Array.isArray(value)) return `[${value.map(placeable).join(',')}]`
  if (typeof value !== 'object' || value === null) return literal(value)
  const entries = Object.entries(value).map(([key, entry]) =>
    `${literal(key)}:${placeable(entry)}`
  )
  return `{${entries.join(',')}}`
}

/** The name Better Auth exports a plugin under, where it isn't the registry's kind. */
const EXPORTS: Readonly<Record<string, string>> = {
  'email-otp': 'emailOTP',
  'magic-link': 'magicLink',
  'two-factor': 'twoFactor',
}

/** The package a plugin is imported from, where it isn't Better Auth's own plugins. */
const PACKAGES: Readonly<Record<string, string>> = {
  passkey: '@better-auth/passkey',
}

function packageOf(kind: string): string {
  return PACKAGES[kind] ?? 'better-auth/plugins'
}

function exportOf(kind: string): string {
  return EXPORTS[kind] ?? kind
}

/**
 * A plugin as code. `email-otp` and `magic-link` are more than their options: khatm stores its
 * codes hashed, takes sign-up from `signUp`, and sends through a capability,
 * which an ejected file doesn't have. The sender is left to the person who
 * ejected, and refuses until they write it.
 */
function pluginCall(
  plugin: { kind: string; options: Record<string, unknown> },
  closed: boolean,
): string {
  if (plugin.kind === 'email-otp') {
    const { expiresInSeconds, ...rest } = plugin.options
    return `emailOTP(${
      literal({
        ...rest,
        ...(expiresInSeconds === undefined
          ? {}
          : { expiresIn: expiresInSeconds }),
        storeOTP: 'hashed',
        ...(closed ? { disableSignUp: true } : {}),
      }).slice(0, -1)
    },
      sendVerificationOTP: async () => {
        throw new Error('Send the sign-in code by email here: khatm did this through its mail capability')
      },
    })`
  }
  if (plugin.kind === 'magic-link') {
    const { expiresInSeconds, ...rest } = plugin.options
    return `magicLink(${
      literal({
        ...rest,
        ...(expiresInSeconds === undefined
          ? {}
          : { expiresIn: expiresInSeconds }),
        storeToken: 'hashed',
        ...(closed ? { disableSignUp: true } : {}),
      }).slice(0, -1)
    },
      sendMagicLink: async () => {
        throw new Error('Send the sign-in link by email here: khatm did this through its mail capability')
      },
    })`
  }
  const { options } = plugin
  return `${exportOf(plugin.kind)}(${
    Object.keys(options).length === 0 ? '' : literal(options)
  })`
}

function secret(ref: SecretRef): string {
  return 'env' in ref
    ? `Deno.env.get(${literal(ref.env)})!`
    : `Deno.readTextFileSync(${literal(ref.file)}).replace(/\\n$/, '')`
}

/**
 * Plain Better Auth code equivalent to a resolved manifest, so anyone can
 * leave the orchestrator and embed Better Auth directly. Nothing here
 * imports khatm. Capabilities that need khatm's code stay as comments.
 */
export function ejectAuth(
  resolved: ResolvedManifest,
  header: { revision: string; manifest: string },
): string {
  const { auth } = resolved
  const database = auth.database
  const imports = new Set<string>(["import { betterAuth } from 'better-auth'"])
  const plugins = [
    ...auth.plugins.map((p) => ({ kind: p.kind, options: p.options })),
    ...Object.keys(resolved.derived).filter((p) => p.startsWith('plugins.'))
      .sort().map((path) => {
        const value = resolved.derived[path].value as {
          kind: string
          options: Record<string, unknown>
        }
        return { kind: value.kind, options: value.options }
      }),
  ]
  for (const from of [...new Set(plugins.map((p) => packageOf(p.kind)))].sort()) {
    const names = plugins.filter((p) => packageOf(p.kind) === from)
      .map((p) => exportOf(p.kind))
    imports.add(`import { ${[...new Set(names)].sort().join(', ')} } from '${from}'`)
  }

  let databaseCode: string
  switch (database.dialect) {
    case 'sqlite':
      imports.add("import { DatabaseSync } from 'node:sqlite'")
      databaseCode = `new DatabaseSync(${secret(database.url)})`
      break
    case 'postgres':
      imports.add("import pg from 'pg'")
      databaseCode = `new pg.Pool({
      connectionString: ${secret(database.url)},${
        database.schema === undefined
          ? ''
          : `\n      options: ${
            literal(`-c search_path=${database.schema},public`)
          },`
      }
    })`
      break
    default:
      databaseCode =
        `undefined /* TODO: pass a ${database.dialect} connection, this build of khatm cannot open one yet */`
  }

  // The newest version signs and verifies session cookies, so it goes first.
  const secrets = [...auth.secrets].sort((a, b) => b.version - a.version)
    .map((s) => `    { version: ${s.version}, value: ${secret(s.value)} },`)
    .join('\n')
  // Closed sign-up is more than a switch: see `SignUpGate` in `@khatm/auth`.
  // `admitted` has no plain equivalent, since the admission service is a
  // capability, so it is ejected as `closed`: nobody registers, which is
  // the safe side of it. Whoever ejected can open the way they need.
  const closed = SignUp.ModeOf(auth.signUp) !== 'open'
  const social = Object.entries(auth.socialProviders).sort(([a], [b]) =>
    a.localeCompare(b)
  ).map(([id, c]) =>
    `    ${id}: { clientId: ${secret(c.clientId)}, clientSecret: ${
      secret(c.clientSecret)
    },${closed ? ' disableSignUp: true,' : ''} },`
  ).join('\n')
  const origins = resolved.derived['trustedOrigins']?.value as
    | string[]
    | undefined
  const cookies = resolved.derived['advanced.crossSubDomainCookies']?.value

  const lines = [
    `baseURL: ${placeable(auth.baseURL)},`,
    `secrets: [\n${secrets}\n  ],`,
    `database: ${databaseCode},`,
  ]
  if (origins) lines.push(`trustedOrigins: ${placeable(origins)},`)
  if (auth.emailAndPassword) {
    lines.push(`emailAndPassword: {
    enabled: ${auth.emailAndPassword.enabled},
    requireEmailVerification: ${
      auth.emailAndPassword.requireVerification ?? false
    },${closed ? '\n    disableSignUp: true,' : ''}
  },`)
  }
  if (closed) {
    // Better Auth ignores `disableSignUp` for a provider's ID token, so users
    // are also refused where they are created, except by an operator through
    // the admin plugin and by code that runs outside any request.
    lines.push(`databaseHooks: {
    user: {
      create: {
        before: (_user, context) => {
          if (!context || context.path === '/admin/create-user') return Promise.resolve()
          throw context.error('FORBIDDEN', { message: 'Sign-up is closed', code: 'SIGN_UP_CLOSED' })
        },
      },
    },
  },`)
  }
  if (social) lines.push(`socialProviders: {\n${social}\n  },`)
  if (plugins.length > 0) {
    lines.push(
      `plugins: [\n${
        plugins.map((p) => `    ${pluginCall(p, closed)},`).join('\n')
      }\n  ],`,
    )
  }
  if (cookies) {
    lines.push(`advanced: { crossSubDomainCookies: ${placeable(cookies)} },`)
  }
  if (auth.sessionPolicy?.rememberedExpiresInSeconds !== undefined) {
    // Plain Better Auth asks nobody to be remembered: every session is the short one.
    lines.push(
      `// khatm kept a person who asked signed in for ${auth.sessionPolicy.rememberedExpiresInSeconds}s; plain Better Auth keeps everyone for expiresIn`,
    )
  }
  if (auth.sessionPolicy !== undefined) {
    const { expiresInSeconds, freshAgeSeconds } = auth.sessionPolicy
    lines.push(`session: ${
      literal({
        ...(expiresInSeconds === undefined
          ? {}
          : { expiresIn: expiresInSeconds }),
        ...(freshAgeSeconds === undefined ? {} : { freshAge: freshAgeSeconds }),
      })
    },`)
  }
  if (auth.hooks.length > 0) {
    lines.push(
      `// khatm capabilities with no plain equivalent yet: ${
        auth.hooks.map((h) => h.name).join(', ')
      }`,
    )
  }

  return `// Generated by khatm from revision ${header.revision} (manifest ${header.manifest}).
// Plain Better Auth: no khatm code is needed to run it.
${[...imports].join('\n')}

export const auth = betterAuth({
  ${lines.join('\n  ')}
})
`
}
