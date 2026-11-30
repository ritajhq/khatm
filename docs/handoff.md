# Better Auth Orchestrator — Design Handoff

Sep 28, 2026 · @Ali

## Purpose

We are building a self-hosted, single-tenant auth appliance: an orchestrator
that takes a declarative config, builds the `betterAuth()` instance from it, and
runs, restarts and manages the auth server process. A CLI and a web console
share the same logic to configure it and administer users.

This inverts Better Auth's usual model. Better Auth normally lives inside the
app, configured in code. Here it becomes a standalone identity provider (IdP),
like a TypeScript-powered Keycloak. Client apps sit on other origins. The first
real consumer, the portal, integrates as a set of first-party apps sharing one
session cookie, with idhn guards in front of its services (see Applications and
consumers). Third-party apps integrating as OAuth/OIDC clients come later,
through Better Auth's oauth-provider and JWT plugins. This decision shapes
everything else, especially the hosted login UI.

Mental model: a small Kubernetes. The config is a manifest (desired state), the
orchestrator is a controller running a reconcile loop, the auth process is a
pod, and the CLI is kubectl.

## Decisions already made

The end state: an operator runs `plan` and `apply` against a config, and the
running auth server switches to the new behavior without dropping sessions.

| Decision      | Choice                                                                                                                     | Consequence                                                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tenancy       | Single-tenant deployable unit, not SaaS                                                                                    | One manifest, one live instance, one branding spec                                                                                                       |
| Packaging     | Two images. The auth image runs the orchestrator as PID 1 plus a Better Auth child process; the console image is stateless | Blue/green works inside the auth container; the console scales to any number of instances                                                                |
| Better Auth   | 1.7, at least 1.7.3                                                                                                        | Portal (on 1.6) upgrades when it adopts khatm; OAuth apps use `@better-auth/oauth-provider`, since 1.7 removed `oidcProvider`                            |
| Interfaces    | CLI and web UI, both thin shells over a shared SDK                                                                         | All logic lives in shared packages                                                                                                                       |
| Artifacts     | Written automatically on every apply                                                                                       | An apply fails if its artifact can't be written                                                                                                          |
| Admin scope   | The web UI is also the user admin console                                                                                  | New Identity Administration context with an audit log                                                                                                    |
| Authorization | idhn, for khatm itself as for any service                                                                                  | khatm has no roles or permissions of its own; idhn guards sit in front of the console and the control API                                                |
| Language      | TypeScript on Deno, domain modeling first                                                                                  | Domain schemas are the source of truth, written in Zod 4: Better Auth already depends on it, and `z.toJSONSchema()` drives the console's generated forms |
| Workspace     | An Ensemble project, like portal and idhn                                                                                  | Layout, build, pack and deploy follow Ensemble (see Workspace layout)                                                                                    |

### Non-goals

- **Authorization.** khatm says who the caller is; what they may do is idhn's
  job (guards, judge, policies), including who may operate khatm itself. khatm
  only publishes the claims idhn reads and the actions its own control API
  exposes.
- **Multi-tenancy.** One deployment serves one product (portal), with one
  manifest and one branding spec.
- **Active-active high availability of the auth container.** One orchestrator
  serves at a time. A second auth container is safe (see Concurrency) but
  passive: it waits on the apply lock and proxies nothing until it holds the
  lease. The console is the part that runs many instances.
- **Running user code.** Hooks and callbacks are named capabilities from a
  registry, never code in the manifest.
- **Importing users from other identity providers** in v1.

## Domain model

Five bounded contexts, each with its own lifecycle:

| Context                 | Owns                                                                 | Notes                                                              |
| ----------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Configuration           | `Manifest`, `Revision`, `AuthSpec`, `Application`, `SessionContract` | Desired state; manifests content-addressed, revisions append-only  |
| Runtime                 | `AuthInstance`, `Deployment`                                         | Actual state: `Starting → Healthy → Draining → Stopped \| Crashed` |
| Control                 | Plan, apply, rollback, status, logs, export, import                  | Exposed through the control API                                    |
| Presentation            | `BrandingSpec`, hosted pages, email templates                        | Separate lifecycle; changes applied hot                            |
| Identity Administration | Users, sessions, accounts, orgs, audit log                           | Goes through Better Auth's admin plugin                            |

Type sketch (design level, not final):

```ts
// Content: what the config says. Same content, same digest, whoever wrote it.
type Manifest = {
  auth: AuthSpec; // serializable, no functions
  branding: BrandingSpec;
  bootstrap?: BootstrapSpec; // users and roles created on first boot only; not part of the digest
};
type ManifestDigest = string; // hash of the canonical serialization of a Manifest

// Event: someone applied a manifest at a point in time.
type Revision = {
  id: RevisionId; // unique per event, not derived from content
  parent?: RevisionId; // the revision that was active when this one was planned
  manifest: ManifestDigest;
  createdAt: Date;
  author: Subject; // idhn's x-idhn-subject for the caller, or "socket"
  reason?: string; // "rollback to r41", "add passkeys"
};

type AuthSpec = {
  baseURL: string;
  secrets: VersionedSecret[]; // Better Auth `secrets`; newest version signs and verifies session cookies, older ones only decrypt
  database: DatabaseSpec;
  emailAndPassword?: { enabled: boolean; requireVerification?: boolean };
  signUp?: { mode: "open" | "closed" }; // absent is open; closed leaves account creation to the operator
  socialProviders: Record<
    ProviderId,
    { clientId: SecretRef; clientSecret: SecretRef }
  >;
  plugins: PluginSpec[]; // discriminated union by `kind`
  hooks: CapabilityRef[]; // named references, not code
  applications: Application[];
  session: SessionContract;
};

// Who signs in through this server. First-party apps share the session cookie;
// OAuth apps (later) get tokens through the oauth-provider plugin.
type Application =
  | {
    kind: "first-party";
    id: AppId; // "dashboard", "admin"
    origin: string; // "https://dashboard.ritaj.app"
    landing?: boolean; // where sign-in goes when no return_to is given
  }
  | {
    kind: "oauth";
    id: AppId;
    redirectUris: string[];
    scopes: string[];
    confidential: boolean; // client secret delivered once, stored hashed by Better Auth
  };

// What resource servers (idhn guards, backends) rely on to identify a caller.
type SessionContract = {
  cookieDomain?: string; // shared parent domain; required once any guard sits on another host
  introspectionURL: string; // internal get-session address guards call, never the public one
  issuer: string; // "portal"
  claims: string[]; // user fields exposed: ["username", "email", "name", "emailVerified", "role"]
};

// Every dialect Better Auth's programmatic migrator supports (its built-in Kysely adapter).
type DatabaseSpec = {
  dialect: "postgres" | "mysql" | "sqlite" | "mssql";
  url: SecretRef;
  schema?: string; // Postgres and MSSQL only: where Better Auth's tables live ("auth" in portal)
};

type SecretRef = { env: string } | { file: string };
type VersionedSecret = { version: number; value: SecretRef };

type ChangeImpact = "hot" | "restart" | "migration" | "manual" | "destructive";
type PlanStep = {
  path: string;
  before: unknown;
  after: unknown;
  impact: ChangeImpact;
};

type Deployment = {
  activeRevision: RevisionId;
  configSource: "file" | "console" | "file-then-console";
  instance: AuthInstance; // one live, plus one transient during rollout
};
```

**Manifest vs. revision.** This is git's split between a tree and a commit. A
`Manifest` is pure content, so its digest is stable: exporting, re-importing or
reverting to the same config always yields the same digest, and "is what's
running what I exported?" is one hash comparison. A `Revision` is the history
event that points at a manifest, so a rollback is a new revision (new id, new
author, new time) whose `manifest` equals an older revision's. An earlier draft
used the manifest hash as the revision id, which made a rollback collide with
the revision it restored and left no place for who did it and why.

**Secrets are invisible to the digest.** A manifest holds `SecretRef`s, never
values, so changing the value behind `{ env: "AUTH_SECRET" }` doesn't change the
digest and `plan()` over manifests can't see it. The deployment therefore
records a **secret fingerprint** per ref at apply time (an HMAC of the resolved
value under a per-install key, never the value itself). `plan` compares current
fingerprints against the active revision's and reports "value changed behind ref
X" as its own step. Fingerprints live in the lock, not the manifest, so they
never leak into the digest or into a Git-committed file.

**Functions don't serialize.** `betterAuth()` takes callbacks (email senders,
hooks, plugin callbacks). The config references them by name through a
**capability registry** of prebuilt behaviors (`email.smtp` and `email.webhook`
today; see `docs/documents/manifest.md`) with parameters. A **plugin registry** maps each plugin `kind`
to a factory plus a schema for its options.

**Authored vs. resolved manifest.** The operator writes the _authored_ manifest.
Before anything else, `core` expands it into the _resolved_ manifest, which is
what the worker is built from, what the digest covers and what `plan` diffs.
Nothing reaches `betterAuth()` that isn't in the resolved form. Expansion rules
live in the registries and are pure functions of the authored manifest plus the
registry version in the lock:

| Derived entry                                                   | Comes from                                                                     |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `trustedOrigins`, CORS origins, login `return_to` allowlist     | `applications`                                                                 |
| `advanced.crossSubDomainCookies`                                | `session.cookieDomain`                                                         |
| `admin` plugin, with khatm's service user in `adminUserIds`     | Always: identity administration runs through it, and it adds the `role` column |
| `oauthProvider` (`@better-auth/oauth-provider`) + `jwt` plugins | any `oauth` application                                                        |
| `bearer` + `deviceAuthorization` plugins (after v1)             | the CLI logging in over HTTP (see Authorization)                               |
| The console's own first-party `Application`                     | the console being enabled                                                      |

Every derived entry carries its rule (`derivedFrom: "applications"`), so `plan`
can say why a line changed even when the operator never wrote it. An operator
can't author a derived entry directly; to change it, they change what it derives
from.

**Invariants and events.** What each aggregate guarantees, and what it
announces:

| Aggregate         | Invariants                                                                                                                    | Events                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `Revision`        | Append-only; `parent` equals the active revision at plan time; its manifest validates and every ref resolves                  | `RevisionPlanned`, `RevisionApplied`, `RevisionRejected`                            |
| `Deployment`      | At most one active revision and one live worker, plus at most one candidate during rollout; active only changes through apply | `WorkerStarted`, `WorkerHealthy`, `TrafficSwitched`, `WorkerCrashed`, `ApplyFailed` |
| `Application`     | Unique id and origin; first-party origins share `cookieDomain` when one is set; no wildcard origins                           | via `RevisionApplied`                                                               |
| `SessionContract` | Claims only name fields some plugin provides; changes are `destructive` for consumers                                         | `SessionContractChanged`                                                            |
| Audit             | Append-only; every control-plane and data-plane write produces exactly one entry                                              | —                                                                                   |

## Applications and consumers

The portal (`ritajhq/portal`, branch `feat/authorization`) is the reference
case: khatm replaces its hand-wired Better Auth service. Everything below is
what portal does by hand today and what khatm must own instead.

### What portal wires by hand

| Concern                        | Portal today                                                                                                                             | Scattered across                                                                                                          |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| App origins                    | dashboard and admin origins as env vars                                                                                                  | Better Auth `trustedOrigins`, the Hono CORS list, and the login page's `return_to` allowlist (injected at container boot) |
| Cookie strategy                | `crossSubDomainCookies` on a shared parent domain (`lvh.me` in dev, the real domain in prod); host-only `SameSite=None` as a fallback    | `core/auth/server`, env                                                                                                   |
| Sign-in round trip             | Apps send users to `auth/login?return_to=<url>`; the login page follows it only to a known app origin, else the dashboard                | `core/auth/client/sign-in.ts`, `apps/auth/client/auth.ts`                                                                 |
| Plugins                        | `emailAndPassword`, `username`, `admin` (for the `role` column only)                                                                     | `core/auth/server`                                                                                                        |
| Caller identity for services   | idhn guards call `get-session` server to server with the session cookie, then forward `x-idhn-subject`, `x-idhn-issuer`, `x-idhn-claims` | one guard manifest per service, each repeating `session_url`, cookie name, issuer and claims                              |
| First admin                    | `grant-admin` task: SQL `update auth."user" set role = 'admin'`                                                                          | `ci/portal/scripts/grant-admin.sh`                                                                                        |
| Migrations                     | `auth-migrate` task running the Better Auth CLI, then a manual restart                                                                   | `ci/portal/scripts/auth-migrate.sh`                                                                                       |
| User lookup for other services | Internal RPC (`users.search`, `users.getByIds`) querying `auth."user"` directly                                                          | `apps/auth/server/users.ts`                                                                                               |

### What khatm owns instead

- **Applications derive the security config.** Each first-party `Application` is
  declared once. khatm derives `trustedOrigins`, CORS, the hosted login page's
  `return_to` allowlist and its default landing app from that list. An origin
  can't be trusted in one place and forgotten in another, and the open-redirect
  check stops being app code.
- **The cookie strategy is validated, not chosen per env.** When apps share a
  parent domain, khatm sets `crossSubDomainCookies`. The host-only
  `SameSite=None` fallback works for browsers but a guard on another host never
  receives the cookie, so `plan` rejects it once any consumer is declared.
- **The session contract is a published interface.** Guards depend on the cookie
  name, the introspection URL, the issuer and the claim names. khatm treats them
  as a contract: it can render the `authentication` block for idhn guard
  manifests (or serve it for guards to fetch), and `plan` flags any change that
  breaks it as `destructive` for consumers. Examples: switching `baseURL`
  between http and https renames the cookie (Better Auth adds the `__Secure-`
  prefix), removing the `username` plugin drops a claim, and changing
  `cookieDomain` logs everyone out.
- **Roles are user data, not khatm permissions.** Portal's `role` claim (`user`,
  `admin`) is a field on the user that idhn policies read. khatm stores and
  edits it through the admin plugin, and never checks it itself.
- **Bootstrap and lookup become product features.** `grant-admin` becomes
  `users set-role <email> admin` (CLI and console), and the first admin can be
  named in the manifest's `bootstrap` block (see First boot). Portal's internal
  users RPC becomes a read-only user directory on the control API (search, get
  by ids), so no service queries Better Auth's tables directly.
- **Role changes lag by the guard cache.** Guards cache each session for
  `ttl_seconds`, 5 seconds by default in idhn. That lag is accepted, so khatm
  pushes nothing to guards. A consumer that wants a shorter lag lowers
  `ttl_seconds`.

### Not needed for portal v1

OAuth/OIDC apps, JWT/JWKS verification and back-channel logout. Portal's
services never verify tokens themselves; the guard in front of them does,
through `get-session`. These stay on the roadmap for third-party apps, and
Better Auth keeps OAuth clients as `oauthClient` rows, so khatm will sync
declared OAuth apps into that table rather than pass them as config.

## Orchestrator runtime

The container runs the orchestrator as PID 1: supervisor, reverse proxy and
control API. It spawns the Better Auth worker as a child process. Two ports face
outward: a public auth port, and a control port reachable only on the internal
network, where the console instances and the control API's idhn guard call it. A
Unix socket, reached via `docker exec`, bypasses the network entirely. The
manifest's `baseURL` is static, so Better Auth builds URLs and cookies from it
and never from the request's `Host`. The proxy therefore only adds
`x-forwarded-host` and `x-forwarded-proto` for logs.

### Apply flow

1. Resolve the authored manifest, validate it against the domain schemas, check
   every `SecretRef` resolves and fingerprint it.
2. Compute the plan: config diff, secret fingerprint diff, and Better Auth's
   migration dry run (see Migrations). Classify each step's impact. Destructive
   steps need explicit confirmation; manual steps block the apply.
3. Take the apply lock and check the plan is still current (see Concurrency).
   Otherwise stop and ask for a re-plan.
4. Write the artifact bundle (see Artifacts). Failure here fails the apply.
5. Run Better Auth's additive migrations while the old worker is still serving
   (safe by construction, see Migrations).
6. Spawn the new worker on a fresh internal port and wait until it is healthy
   (see Health).
7. Switch the proxy upstream, then record the revision as active with a
   compare-and-swap on the previous active revision. If recording fails, switch
   back and stop the new worker. Only then drain and stop the old worker.
8. Write the audit entry and release the lock. On failure at any step, the old
   worker keeps serving and the lock is released.

### Concurrency

Two operators, a console edit racing a CLI apply, or a file-mode boot racing a
console apply can all try to change the active revision. Two rules settle it,
like a compare-and-swap:

- **A plan is bound to its base.** A plan records the active revision it was
  computed against (`base`), the desired manifest digest and the secret
  fingerprints it saw. `apply` takes a plan, not a manifest, and is refused when
  the active revision is no longer `base` or a fingerprint changed since. The
  operator re-plans and sees the other change in the diff instead of silently
  overwriting it.
- **One apply at a time.** Applies serialize on a lock held in the database (a
  lease row with holder and expiry, renewed while the apply runs), so it also
  holds across two containers. A lease that expires mid-apply means the holder
  died: the next holder finds the candidate worker gone, the active revision
  unchanged, and starts clean.

Rollback and import go through the same path: they produce a plan against the
current base.

### Health

A worker is healthy when all of these pass, in order, within a timeout:

1. The process is up and listening on its internal port.
2. `GET /api/auth/ok` answers 200.
3. A `get-session` call with no cookie answers `null`, which proves the database
   and schema are reachable. A missing table fails here, not on the first real
   sign-in.
4. Every declared first-party origin passes the CORS preflight the proxy will
   see.

The same checks, run against the live worker, back `status` and the container's
own health endpoint.

### Change impact

| Impact      | Examples                                                                                                                                                                                                                     | Handling                                                               |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| hot         | Branding, copy                                                                                                                                                                                                               | No process change                                                      |
| restart     | New social provider, rate limits, sign-up opened or closed, an older secret version added (decryption only), the database URL or a provider credential changed behind the same ref                                                                     | Blue/green swap                                                        |
| migration   | Plugin added (organization, 2FA)                                                                                                                                                                                             | Additive migrate, then swap                                            |
| manual      | Better Auth upgrade with a data step, a renamed field or table, a required column with no default on a populated table                                                                                                       | Apply refused until the operator runs the documented step and re-plans |
| destructive | Plugin removed (its tables stay but go unused), a new newest secret version (it signs session cookies from then on), any secret version removed, a signing secret's value changed behind the same ref (all log everyone out) | Explicit confirmation                                                  |

Sessions live in the database, so a normal restart logs nobody out. Rotating the
secret logs everyone out: Better Auth signs and verifies the session cookie with
the newest `secrets` version only (verified against 1.7.6,
`ctx.context.secret = secrets[0]`); older versions are used only to decrypt data
that other features encrypted. So rotation is `destructive` and needs
confirmation. Adding a version that is not the newest is a `restart`.

### Migrations

Better Auth owns its schema, and its migrator (`getMigrations(options)` from
`better-auth/db/migration`, the same code the `auth migrate` CLI runs) is
**additive only**: it creates missing tables, adds missing columns and indexes,
and never drops, renames or retypes anything. A type mismatch is only logged as
a warning. It refuses (`UnsafeMigrationError`) to add a required column with no
default to a table that already has rows. It only works with the built-in Kysely
adapter, which is what the orchestrator uses.

That shapes the whole design:

- **Plugin changes are safe during blue/green.** The old worker ignores tables
  and columns it doesn't know, so migrating before the swap can't break it. This
  is the expand half of expand/contract, and it is the only half the
  orchestrator ever runs automatically.
- **`plan` runs the migrator as a dry run.**
  `getMigrations(..., { throwOnUnsafe: false })` returns `toBeCreated`,
  `toBeAdded` and `unsafeChanges` without touching the database. The plan shows
  the tables and columns as `migration` steps and each unsafe change as a
  `manual` step.
- **Breaking changes come from outside the migrator.** The migrator can't
  express them, so it never runs them:
  - Better Auth upgrades with data steps. The 1.7 upgrade guide, for example,
    requires copying `oauthApplication` rows into the new `oauthClient` table
    and remapping Microsoft account ids to `oid`. The CLI adds the new tables
    but copies nothing.
  - Renaming a field or table through Better Auth's `fields`/`modelName`
    options. The migrator adds the new column and silently strands the old data.
  - Contract steps: dropping a removed plugin's tables, or tightening a column
    to `NOT NULL`.

  The plugin registry and the version lock declare these as known `manual` steps
  per version or option, with the guide link and the SQL to review. The
  orchestrator never runs them on its own in v1.
- **Portal's move from 1.6 to 1.7 is additive for its plugins** (email and
  password, username, admin): none of the 1.7 data steps apply to them. The one
  preflight is the guide's duplicate `(providerId, accountId)` check, which the
  registry runs as a `manual` step in `plan`. Better Auth 1.7.0 to 1.7.2 added a
  required `issuer` column that 1.7.3 removed, which is why the pin starts at
  1.7.3.
- **Rollback is a new apply of an older manifest.** Because migrations only add,
  rolling back config is always schema-safe: the older worker ignores the extra
  tables. The exception is a Better Auth version rollback after a data step,
  which `plan` marks `manual`.
- **The worker caches its schema check** until it restarts (portal hit this), so
  a migration only takes effect for the new worker, which is another reason
  migrations run before the swap and never against a live worker.

**Alternative considered:** swapping the `auth` handler in-process. It's simpler
and has zero downtime, but a bad config can crash the orchestrator. The
child-process design was preferred for crash isolation.

### State and secrets

- Auth data lives in the operator's database.
- Config revisions, plans, the apply lock and the audit log live in the same
  database, next to Better Auth's tables but never visible to its migrator: in a
  `khatm` schema on Postgres and MSSQL, and as `khatm_`-prefixed tables on MySQL
  and SQLite, which have no separate schemas. The apply lock is a lease row, so
  it works the same on every dialect.
- With Postgres, MySQL or MSSQL the container is stateless apart from the
  database. With SQLite the database is a file on a volume that both workers
  open during a swap, so khatm turns on WAL mode and SQLite suits single-host
  deployments only.
- Secrets come only from env vars or mounted files. The config holds references,
  never values.
- Branding assets are stored in the database as blobs, so a database backup
  covers everything.

### Config source policy

`configSource` resolves the conflict between a mounted config file (GitOps) and
console edits:

- `file`: the mounted file wins on every boot; console config editing is
  read-only, runtime controls still work.
- `console`: the database is the source of truth; no file is read.
- `file-then-console`: the file seeds the first boot only.

### First boot

1. Read the orchestrator's own database from the environment (`KHATM_STORE`: a
   Postgres URL or a SQLite path, since there is no manifest yet to name it),
   and run the orchestrator's own migrations. `doctor` later checks that it
   matches the manifest's database.
2. With no revisions yet: load the mounted file, or create a default revision
   (email and password, default branding).
3. Apply the manifest's `bootstrap` block once, the first time a live revision
   has one: create the users it names that don't exist yet and set the roles it
   gives them. Users it creates have no password, so the operator sets one over
   the socket
   (`printf '%s' "$PASSWORD" | docker exec -i khatm khatm users set-password root@example.com`).
   Each step is idempotent, so a failed run is retried on the next apply or
   start. After it succeeds it never runs again, and later edits to the block
   are ignored.
4. The operator uses the Unix socket until the console and its idhn guard are
   set up: `docker exec khatm khatm plan` and `apply` work before anyone can
   sign in.

`khatm doctor [manifest.json] [--guard file.yaml …]` (control procedure
`khatm.doctor`, also a card on the console's overview) checks the active or a
given manifest from where the orchestrator runs: that every secret resolves,
that the auth database is reachable and what the next apply would migrate,
whether khatm's own store is the auth database, that the serving worker and the
public base URL answer, base URL and cookie consistency (plain http on a public
host, apps the session cookie never reaches), the OAuth redirect URIs to
register with each provider, and consumers' guard manifests against the session
contract (session URL, cookie name, issuer, claims). It exits 1 when a check
fails.

## Shared code architecture

The CLI and web UI are two remotes for the same TV: the protocol is the product,
and neither shell contains auth logic.

### Workspace layout

khatm is an Ensemble project, so the split follows Ensemble's rule: `core`
speaks khatm's domain, `libs` is generic enough for any project, and each app is
a separately buildable unit.

| Path                        | Contents                                                                                                                                                                                                                                                                                                | Used by                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `source/core/spec`          | Domain types and schemas (Manifest, Revision, AuthSpec, Application, SessionContract, BrandingSpec), `resolve()`, canonical serialization, `plan(current, desired)`. Pure, no I/O.                                                                                                                      | Everything                                |
| `source/core/auth`          | Builds `betterAuth()` from a resolved manifest: database opening per dialect, plugin factories, secret resolution and fingerprints, the migration dry run and runner. The registry keeps schemas and derivations only                                                                                   | worker, orchestrator                      |
| `source/core/deployment`    | The apply flow behind ports (revision store, apply lock, workers, traffic, migrator, secrets, artifacts): plan, blue/green swap, health checks, crash restart, rollback. In-memory fakes for tests                                                                                                      | orchestrator                              |
| `source/core/bundle`        | Builds a revision's reproducibility bundle: manifests, lock, required secrets, branding, `plan.md` and the ejected `auth.ts`; verifies a bundle is consistent                                                                                                                                           | orchestrator, cli                         |
| `source/core/registry`      | Plugin and capability registries: option schemas, factories, derivation rules, known `manual` steps per version                                                                                                                                                                                         | orchestrator, worker, console             |
| `source/core/contract`      | The control API: procedure names with input and output schemas (`khatm.plan`, `apply`, `rollback`, `status`, `history`, `events`, `export`, `manifest`; `users.*`, `sessions.revoke`, `audit.list`) and the error codes. `@khatm/contract/guard` generates the idhn guard manifests from the procedures | orchestrator (server), `core/client`, cli |
| `source/core/client`        | SDK: connection (HTTP or Unix socket), sending the caller's session headers, typed `client.api.plan(...)` calls                                                                                                                                                                                         | cli, console                              |
| `source/libs/supervisor`    | Child process lifecycle and a switchable reverse proxy, nothing auth-specific                                                                                                                                                                                                                           | orchestrator                              |
| `source/libs/ui`            | shadcn-style React components (button, card, input, table, ...) shared by the login and console apps                                                                                                                                                                                                    | login, console                            |
| `source/apps/orchestrator`  | PID 1: supervisor, proxy, control API, revision store, apply lock                                                                                                                                                                                                                                       | —                                         |
| `source/apps/worker`        | The Better Auth process, built from a resolved manifest it is handed at start                                                                                                                                                                                                                           | —                                         |
| `source/apps/cli`           | Commands, prompts, table output                                                                                                                                                                                                                                                                         | Operators, scripts                        |
| `source/apps/console`       | `server.ts` serves the built SPA, relays `POST /control/<procedure>` to the control API and renders branding previews; `src/` is the React app (overview, revisions, configuration forms, branding). Stateless                                                                                          | Whoever idhn lets in                      |
| `source/core/pages`         | What the hosted pages need from a resolved manifest: `PageConfig`, message catalog, `safeReturnTo`, theme CSS. Pure, used by the worker and the login app                                                                                                                                               | worker, login                             |
| `source/apps/login`         | Hosted sign-in pages (React, Tailwind, shadcn-style components), built to static files the worker serves                                                                                                                                                                                                | End users                                 |
| `source/ship/khatm`         | The auth image: orchestrator and worker                                                                                                                                                                                                                                                                 | —                                         |
| `source/ship/console`       | The console image                                                                                                                                                                                                                                                                                       | —                                         |
| `source/ship/guard/control` | The idhn guard manifest for the control API, one action per contract procedure                                                                                                                                                                                                                          | Consumers' idhn deployment                |
| `source/ship/guard/console` | The idhn guard manifest for the console: `console.relay` (with the procedure as a fact) and `console.visit`                                                                                                                                                                                             | Consumers' idhn deployment                |
| `ci/khatm/delivery.yml`     | Dev stack: Postgres plus khatm, run with `ens develop khatm`. Other dialects are tested against their own database entries                                                                                                                                                                              | Contributors                              |

Consumers deploy khatm as two `compute` entries in their own delivery manifest:
`khatm` with one replica and `khatm-console` with as many as they like, each
behind an idhn guard. For portal, they replace today's `auth` and `auth-web`
computes and the `auth-migrate` and `grant-admin` tasks.

Running Better Auth on Deno is proven by portal. khatm avoids portal's one Deno
snag, the migrate CLI failing to resolve workspace imports, because it calls
`getMigrations()` in-process instead of the CLI.

### Authorization

khatm authenticates and idhn authorizes, for khatm's own surfaces exactly as for
portal's services:

- **Console.** An idhn guard sits in front of the console. Operators sign in on
  the hosted login like any user, and idhn policies decide who gets in. The
  console forwards the caller's session to the control API.
- **Control API over HTTP.** An idhn guard sits in front of the control port.
  khatm ships its guard manifest (`source/ship/guard/control`): one action per
  contract procedure (`khatm.plan`, `khatm.apply`, `users.ban`, ...) with the
  facts policies need, such as the target user id. The policies are the
  consumer's. The orchestrator reads the caller from `x-idhn-subject` for
  revisions and the audit log, and trusts nothing else about them.
- **CLI.** In v1 the CLI talks only over the Unix socket (`docker exec`, or
  `kubectl exec` on Kubernetes), so whoever can exec into the container can
  operate khatm. A remote CLI over HTTP comes later and needs two pieces:
  - khatm derives Better Auth's `deviceAuthorization` and `bearer` plugins.
    `khatm login` prints a code, the operator approves it in the browser, and
    `/device/token` returns a raw session token, which the CLI sends as
    `Authorization: Bearer`.
  - idhn's `session-bearer` scheme (built on idhn's `feat/session-bearer`) reads
    the bearer header and forwards only it to `session_url`, where the bearer
    plugin turns it into a session. The raw token can't ride in the cookie
    instead, because `get-session` only accepts a signed cookie and the device
    flow never sets one.
  - The control API's guard lists both schemes, so the console's cookie and the
    CLI's bearer header reach the same guard. The first scheme whose credential
    a request carries decides, and an invalid credential never falls through to
    the next:

    ```yaml
    authentication:
      - scheme: session-cookie
        session_url: http://khatm:4100/api/auth/get-session
        issuer: portal
      - scheme: session-bearer
        session_url: http://khatm:4100/api/auth/get-session
        issuer: portal
    ```
- **Unix socket** (`docker exec khatm khatm plan`): trusted by filesystem
  access, no guard. It is the break-glass path when a bad config breaks sign-in,
  and every use is audited as the `socket` subject.

Contract namespaces: `revisions.*`, `plan`, `apply`, `rollback`, `status`,
`logs.stream`, `branding.preview`, `export`, `import`, `users.*`, `sessions.*`,
`orgs.*`, `audit.*`.

Guidelines:

- The contract is plain HTTP with Zod schemas: each procedure is a JSON POST to
  its own name (`khatm.plan`, `khatm.apply`, ...), which is exactly what idhn
  guard manifests match on, so the guard manifest is one action per procedure
  with facts read from the body. Errors come back as
  `{ error: { code, message, steps?, details? } }` with a fixed code list.
  Portal's Horizon/mux libraries were the first plan, but `@ritaj/mux` is not
  published to JSR (it is a workspace member of portal, and depends on
  unpublished `@ritaj/event` and `@ritaj/storage`), so khatm cannot depend on
  it. The procedure names and body shapes are what a mux adapter would wrap if
  portal publishes it later. Streaming (`logs.stream`) is not built;
  `khatm.events` returns the recent events instead.
- Workflows such as "plan → confirm destructive steps → apply → wait until
  healthy" live in the SDK. Shells only supply the confirmation callback, so
  behavior can't drift.
- Because `core` runs client-side, the CLI and UI validate and preview plans
  before any round trip.
- The web UI generates config forms from the plugin option schemas, so a new
  registry entry yields validation and a form at once.
- Layering test: an `if` about auth config inside a shell belongs in `core`.

## Reproducibility artifacts

Every apply writes a bundle so that, given the bundle and the same database,
anyone can recreate an identical instance. Think `package.json` plus
`package-lock.json`: what you wanted, and exactly what you got.

### Bundle contents

| File                                     | Purpose                                                                                                                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `manifest.json`                          | The resolved manifest, secret refs only, canonical serialization. Its hash is the manifest digest.                                                                                                                             |
| `manifest.authored.json`                 | What the operator wrote, in the same format as a file-mode config file                                                                                                                                                         |
| `revision.json`                          | Revision id, parent, author, time, reason, manifest digest                                                                                                                                                                     |
| `lock.json`                              | Orchestrator image digest, Better Auth version, each plugin's version, registry schema version, secret fingerprints per ref                                                                                                    |
| `secrets.required.json` + `.env.example` | Every referenced secret with a description                                                                                                                                                                                     |
| `migrations/`                            | SQL this revision needs, reviewable by a DBA. **Not built yet:** Better Auth's `compileMigrations()` only produces the delta against a live database, so a deterministic full-schema file needs a scratch database per dialect |
| `branding/`                              | Tokens, message bundles, custom CSS, assets, content-hashed                                                                                                                                                                    |
| `plan.md`                                | Human-readable diff from the parent revision with impact levels                                                                                                                                                                |
| `auth.ts`                                | Eject file: equivalent plain Better Auth code, capabilities turned into stubs                                                                                                                                                  |
| `deploy/`                                | Delivery manifest `compute` entries for Ensemble, pinned to the image digests, and the rendered idhn `authentication` block. **Not built yet**                                                                                 |

The eject file removes lock-in: anyone can leave the orchestrator and embed
Better Auth directly, its native model. It also lets operators read exactly what
gets built.

### Write rules

- Order: bundle written before migration and traffic switch; a write failure
  fails the apply.
- Atomic: write to a temp directory, then rename.
- Location: `<artifacts>/<revision-id>/` on a volume (`KHATM_ARTIFACTS`), plus
  revision history and hashes in the database. Bundles are deterministic, so a
  lost volume can be regenerated.
- `<artifacts>/current` symlinks to the active revision, moved after the
  revision is recorded as active.
- Bundles are built by `core/bundle` from the recorded state (resolved manifest,
  authored manifest, fingerprints, parent), so any past revision's bundle can be
  regenerated, which is what `export` does. The revision store keeps the
  authored manifest for that reason.
- Retention: keep all by default, optional `keepLast: n`; never prune the active
  revision or its parent.
- Artifacts never contain user data or PII.

### Round trip

- `khatm export [revision]` (control procedure `khatm.export`, active revision
  by default) writes a bundle directory; `khatm import <dir>` checks that the
  bundle's manifest, revision and lock agree, then plans and applies its
  `manifest.authored.json` like any other apply. The lock is checked for
  consistency only; comparing image and Better Auth versions against the running
  instance is not done yet. Verified by exporting from one running orchestrator
  and importing into another: identical manifest digests.
- Exporting from a console-configured instance and committing
  `manifest.authored.json` to Git is the migration path to file mode.
- `manifest.json` and `lock.json` together answer "is what's running what I
  exported?": same manifest digest, same lock (image, versions, secret
  fingerprints). Recording or signing each bundle's hash lets you verify later
  that what's running matches what was exported.

## Admin console and identity administration

### Console deployment

The console runs in its own container so it can run as many instances as needed:

- **Stateless.** It holds no config, lock or session state. Every read and write
  goes through the control API, so the orchestrator stays the single writer and
  the apply lock still covers every change.
- **Sessions come from the auth server.** The console is a first-party
  `Application` (derived when the console is enabled), so the shared session
  cookie reaches it like any portal app.
- **Streams are per viewer.** Each instance opens its own `logs.stream` and
  status subscriptions to the orchestrator, and nothing is shared between
  instances.
- **UI reference: [Better Auth Console](https://better-auth-console.com)**
  ([repo](https://github.com/arc0ai/better-auth-console), MIT, built with
  shadcn). Follow its screens and layout: a dashboard with signup and session
  analytics, user management (create, ban, delete), sessions, linked OAuth
  accounts, organizations and teams, API keys, and panels that appear only when
  their plugin is installed. Don't follow its data path: it reads and writes the
  Better Auth database directly, while khatm's console goes through the control
  API and Better Auth (see Rules). Its repository only holds a README so far, so
  the [live demo](https://demo.better-auth-console.com) is the reference until
  the source is published.
- **Branding preview is local.** The console renders a draft BrandingSpec with
  `core/spec` and the login package, without calling the worker, so previews
  don't load the auth server.

The web UI manages two planes: the control plane (how auth is configured) and
the data plane (the people who use it). Like a router's app: one screen
configures the Wi-Fi, another shows connected devices. Keep them separate in
code, and give each its own idhn actions.

### Operations

List and search users; look users up by id (the directory other services use);
view sessions and linked accounts; create users; ban and unban; revoke one
session or all; set a password or mark the email verified; set a user's role;
remove a user. Managing orgs and memberships waits for that plugin. Password
reset by email waits for email delivery.

### Rules

- **Go through Better Auth, not SQL.** Admin actions call Better Auth's admin
  endpoints so hooks, validation and plugin cleanup still run. Every one of them
  except `create-user` requires a session, and the admin plugin checks that
  session's user against its own roles. So:
  - khatm always derives the admin plugin (`derived[plugins.admin]`, from
    `khatm.administration`), with the **khatm service user** (`khatm-service`,
    `service@khatm.invalid`) in its `adminUserIds`, which passes every
    permission check. Each worker creates the service user at start when it's
    missing. It has no account, so it can never sign in, it never appears in
    `users.list` or `users.lookup`, and every procedure refuses to act on it
    (`protected_user`).
  - The worker exposes a small **internal admin surface** on a second loopback
    port (`ADMIN_PORT`) that the proxy never forwards to, and it only answers
    the orchestrator's random per-process bearer token (`KHATM_ADMIN_TOKEN`).
    For each call it creates a session for the service user through Better
    Auth's internal adapter that expires within a minute, signs it with the
    newest secret the way Better Auth signs cookies, calls `auth.api.*`
    in-process with that cookie, and deletes the session afterwards.
  - Reads that the admin plugin has no endpoint for (a user's linked accounts,
    lookup by email or ids) use the internal adapter directly. Every write goes
    through an admin endpoint.
  - Sessions are addressed by id on the control API. Their tokens are
    credentials, so they never leave the worker.
  - idhn has already authorized the human before the call reaches the
    orchestrator. The audit entry names the human from `x-idhn-subject`, never
    the service user.
- **Config-aware screens.** Panels appear based on the active config (orgs, 2FA
  status and reset, passkey list). The plugin registry declares which admin
  panels each plugin adds.
- **CLI parity.** `users list --search`, `users ban <user>`,
  `sessions revoke <user>`, and the rest, where a user is an id or an email.
  `users set-password` reads the password from stdin so it never lands in shell
  history. Removing a user needs `--yes` (the procedure's `confirmed`).
- **No impersonation in v1.** Better Auth records the calling session's user as
  `impersonatedBy`, and `stop-impersonating` puts that user's session back in
  the browser. Through the service user, that would hand a person the service
  user's session. Impersonation needs its own khatm flow, tied to the human's
  session, and waits until after v1.

### Audit log

An append-only audit log in the orchestrator's database (`khatm.audit`, or
`khatm_audit`) records both planes: control-plane changes (apply, rollback,
export, and import, which is an apply) and every data-plane change (create, ban,
unban, set role, verify, set password, remove, revoke sessions). Each entry says
who did what to whom (the idhn subject, `socket`, or `khatm` for the bootstrap),
when, how it ended (`ok` or the error code, so refused attempts show too), and
the revision when there is one. Details keep the input minus the manifest and
any password. Reads, `plan` included, aren't recorded: the console plans on
every edit, and a plan changes nothing. `audit.list` reads it newest first,
filtered by actor or target and paged with `before`. It's separate from
artifacts.

## Branding and hosted UI

Because the auth server is an IdP, it owns the login pages (users are redirected
to it and back). This is the Auth0 "Universal Login" problem.

**Core principle:** what appears on a page is derived from `AuthSpec` (password
fields, passkey button, provider buttons, 2FA step); how it looks comes from
`BrandingSpec`. Enabling a feature never touches the theme, and a theme change
never risks breaking auth.

### Customization layers

| Layer            | What it covers                                                                                                   | Risk              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------- |
| 1. Design tokens | Colors, logo, favicon, font, radius, light/dark, layout variant (card or split screen), as CSS custom properties | None, applied hot |
| 2. Copy and i18n | Every string overridable per locale, keyed message bundles                                                       | None              |
| 3. Scoped CSS    | `branding.parts`: declarations per stable part name, applied to `[data-khatm-part="<name>"]`                     | Low               |
| 4. Slots         | `branding.slots`: sanitized HTML per locale for the header, footer and legal text                                | Medium            |
| 5. Headless      | `branding.pages: headless`: API only; client apps build their own pages with the Better Auth client              | Customer-owned    |

- **Scoped CSS without a stylesheet.** Operators don't write selectors. They
  write declarations per part (`parts: { card: { border-radius: "0" } }`), and
  khatm writes each as a `:root [data-khatm-part="card"]` rule into the same
  inline stylesheet as the tokens, allowed by its hash in the CSP. Values follow
  the token rules, so a rule can't close itself, start another or fetch
  anything. The part names (`PART_NAMES` in `core/spec`: page, brand, card,
  header, title, description, content, form, field, label, input, submit,
  social, provider, alert, switch and the slots) are a public interface: the
  list only grows.
- **Slots are rebuilt, not filtered.** The sanitizer writes allowed tags (p, a,
  strong, em, b, i, small, span, br and lists) out again with no attributes
  except a link's `href`, which must be http(s), mailto or a path, and escapes
  everything else as text. The manifest parser rejects a slot the sanitizer
  would change, so the operator finds out at plan time, and the pages sanitize
  again before rendering.
- **Headless** keeps the API and CORS for the declared apps and serves no
  `/login`, `/signup` or `/error`.
- **A closed instance** (`auth.signUp.mode: closed`) has no sign-up page:
  `/signup` redirects to `/login`, and the sign-in page has no link to it.

### Implementation notes

- Build hosted pages and the console in React with shadcn/ui and Tailwind, like
  idhn's web app, and theme them only through CSS variables (shadcn's theme
  tokens are CSS variables already). The hosted pages start from portal's
  `apps/auth/client` screens.
- Emails (verification, reset, magic link) use the same tokens; the rendering
  library is open.
- Optional per-OAuth-client branding overrides.
- Live preview in the console renders a draft BrandingSpec across every page
  state (sign-in, sign-up, error, 2FA, email) before apply. Branding changes
  almost never need a process restart.

## Decisions and build order

### Decided questions

| Question                                  | Decision                                                                                                                                                                                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Better Auth version and first registry    | 1.7, at least 1.7.3. The registry ships portal's plugins: email and password, username, admin                                                                                                                                       |
| Databases at launch                       | Every dialect `getMigrations()` supports: Postgres, MySQL, SQLite and MSSQL. Portal's Postgres is the reference; each dialect's Deno driver is checked when its registry entry is built                                             |
| Control API transport                     | JSON over HTTP, one POST per procedure, Zod schemas in `core/contract`; a Horizon/mux adapter can come once `@ritaj/mux` is published                                                                                               |
| Programmatic migrations                   | `getMigrations()` from `better-auth/db/migration`: dry run in `plan`, run in `apply`                                                                                                                                                |
| Contract steps (dropping orphaned tables) | Never run by khatm in v1. `plan` lists them and the bundle carries their SQL for the operator                                                                                                                                       |
| Hosted pages and console framework        | React with shadcn/ui and Tailwind, themed through CSS variables. The console's UI follows Better Auth Console (see Console deployment)                                                                                              |
| Prebuilt capabilities in v1               | `email.smtp` and `email.webhook`, for verification and password reset; each fills the `mail` slot. Portal needs none today                                                                                                          |
| Default `configSource`                    | `file`: the manifest lives in the consumer's repo next to its delivery manifest, which is how Ensemble projects already work                                                                                                        |
| Admin operations under idhn               | A credential-less service user in `adminUserIds`, called in-process by the worker (see Rules)                                                                                                                                       |
| Impersonation                             | Not in v1 (see Rules)                                                                                                                                                                                                               |
| idhn guard `authentication` blocks        | khatm renders them into the bundle (`deploy/idhn/authentication.yaml`) and `doctor` checks consumer guard manifests against the session contract. Nothing is served at runtime, because guard manifests are baked into guard images |
| Session invalidation pushed to guards     | No. idhn's 5-second default `ttl_seconds` is the accepted lag                                                                                                                                                                       |
| CLI over HTTP                             | After v1. idhn's side is ready on `feat/session-bearer`; khatm's side is deriving `bearer` and `deviceAuthorization` plus `khatm login` (see Authorization)                                                                         |
| Where khatm keeps its own tables          | A `khatm` schema on Postgres and MSSQL, `khatm_`-prefixed tables on MySQL and SQLite (see State and secrets)                                                                                                                        |

### Suggested build order

Working backwards from a demo where `apply` swaps a running instance:

1. (done) `core/spec` and `core/registry`: AuthSpec schema for portal's plugin
   set (email and password, username, admin) plus `Application` and
   `SessionContract`, canonical serialization, `plan()` with impact
   classification.
2. (done, `feat/orchestrator`) Orchestrator: supervisor, child worker built from
   a resolved manifest, reverse proxy, health checks, blue/green swap, revision
   storage, apply lock. Built and tested end to end on SQLite and Postgres.
   MySQL and MSSQL are declared in the spec, but `openDatabase` refuses them
   until their Deno drivers are chosen; the SQL stores also cover only SQLite
   and Postgres for now.
3. (done, `feat/orchestrator`) `core/contract` + `core/client` + minimal CLI
   (Unix socket first): `plan`, `apply`, `status`, `history`, `events`,
   `rollback`. The control port trusts `x-idhn-subject` for the caller, the
   socket is `socket`. The CLI over HTTP with a bearer token waits for the
   console step.
4. (done, `feat/orchestrator`) Artifact bundle on apply, then `export`/`import`
   and the `auth.ts` eject file. Missing from the bundle: `migrations/` and
   `deploy/` (see Bundle contents). `core/bundle` is the new package; a test
   loads the generated `auth.ts` and checks it builds the same options as
   `createAuth`.
5. (done, `feat/orchestrator`) Hosted login pages with design tokens and copy
   overrides. What exists:
   - `core/pages` projects the resolved manifest into a `PageConfig` (sign-in
     methods, username, providers, allowed `return_to` origins, landing app,
     message overrides) and holds the message catalog, `safeReturnTo` and the
     token-to-CSS step.
   - `apps/login` is the React 19, Tailwind 4 and shadcn-style app: sign-in
     (email or username, social buttons), sign-up, error and "no sign-in method"
     pages.
   - The worker serves it at `/login`, `/signup` and `/error` (`/` redirects to
     `/login`), with the theme injected as one `:root` rule, the config as JSON,
     and a strict CSP: the theme rule is allowed by its hash, nothing else
     inline.
   - `BrandingSpec` gained an optional `name`, and token names and values are
     validated at parse time (no braces, semicolons, comments, `url()` or
     `@import`), so a manifest can't inject CSS.
   - A Playwright test drives real Chromium through the proxy: sign up, sign in
     by username, a wrong password, `return_to` to a stranger falling back to
     the landing app, a token reaching the page, and Italian copy chosen by
     browser language, with no console errors.
   - Not done: passkey, 2FA and password-reset pages (their plugins aren't in
     the registry yet), assets such as a logo, dark mode toggling beyond the
     system preference, and email templates.
   - Build: `deno task build` in `apps/login` runs esbuild and the Tailwind CLI
     directly, because `@ritaj/ui` and `@ritaj/design` are not published and
     Ensemble's `ens` build can't be run in this environment. The worker reads
     the result from `KHATM_LOGIN_DIST` (default `apps/login/dist`); wrapping
     the same build in an Ensemble target is left for the delivery step. The
     workspace sets `nodeModulesDir: auto` for this.
6. (done, `feat/orchestrator`) Console and the idhn guard manifests. What
   exists:
   - `@khatm/contract/guard` generates both guard manifests from a resolved
     manifest, and `khatm guard <control|console> <manifest.json>` prints them.
     The shipped files in `source/ship/guard` are the output for the portal
     fixture, and a test keeps them in sync. Both parse with idhn's own manifest
     loader.
   - The control manifest has one `POST /<procedure>` action per procedure, with
     facts for policies: `confirmed` and `reason` on apply, `revision` and
     `confirmed` on rollback, `revision` on export and manifest.
   - Only the `session-cookie` scheme is listed for now. `session-bearer` waits
     until khatm derives the `bearer` and `deviceAuthorization` plugins for the
     remote CLI.
   - `apps/console` is a stateless server plus a React SPA built with the same
     esbuild and Tailwind setup as the login app. The server relays only
     `cookie`, `authorization` and `content-type` to the control URL, and only
     for known procedures, so the guard in front of the control port sees the
     same session the console's guard saw.
   - Screens: overview (active revision and events), revisions (download a
     bundle, roll back with confirmation), configuration (plugins toggled on and
     off, their options as forms generated from the registry schemas), and
     branding (tokens and name, with a live preview). Every change goes through
     Plan, then Apply with the plan's base revision and, for restart or
     destructive plans, a confirmation.
   - The branding preview is rendered by the console server from the draft with
     `core/pages`, in a same-origin iframe, without calling the worker.
   - A Playwright test runs two console instances behind a stub authn-only
     guard: anonymous calls get 401, an operator signs up on the hosted login,
     turns the username plugin on through its form, plans and applies (the
     revision's author is the user id), then rolls back from the other instance,
     and the branding preview picks up a token change.
   - Checked by hand with idhn's real standalone guard (`feat/session-bearer`,
     `ENFORCEMENT=authn-only`) in front of the control port and the console
     relaying to it: no cookie gets 401, a session reaches the orchestrator, and
     a spoofed `x-idhn-subject` is replaced by the guard, so the recorded author
     is the real user id.
   - Not done: the console isn't derived as an `Application`, so operators add
     it to `applications` themselves for now; no `logs.stream` or live status
     subscription (the overview reloads events on demand); no message (copy)
     editor in branding; no data-plane screens, which are step 7.
7. (done, `feat/orchestrator`) Identity administration and the audit log. What
   exists:
   - The contract's data-plane procedures: `users.list`, `users.lookup`,
     `users.get`, `users.create`, `users.ban`, `users.unban`, `users.setRole`,
     `users.verifyEmail`, `users.setPassword`, `users.remove`,
     `sessions.revoke`, plus `audit.list`, with the new errors `unknown_user`,
     `protected_user` and `rejected` (Better Auth said no, for example a too
     short password). The control guard manifest gives policies the `user`, the
     `role` being granted and `confirmed` as facts, never a password.
   - `core/auth`'s `Administration` runs them through the admin plugin as the
     service user (see Rules). The worker serves it on its admin port, and the
     orchestrator relays each call to the serving worker, so the admin surface
     follows a blue/green swap.
   - The orchestrator records the audit log and runs the bootstrap block (see
     First boot and Audit log).
   - The CLI has `users …`, `sessions revoke` and `audit`. The console has a
     Users screen (search, paging, a panel with role, ban, verification,
     password, sign-in methods, sessions and removal) and an Audit screen that
     shows actors and targets by email, kept apart from the control-plane tabs.
   - Tests: `Administration` against real Better Auth, the orchestrator end to
     end on SQLite and Postgres (bootstrap, ban signing the user out and
     blocking sign-in, the admin surface moving with a swap, the audit trail),
     and the console browser test driving Users and Audit behind the stub guard.
     The new guard manifest parses with idhn's loader on `feat/session-bearer`.
   - Not done: organisations and teams, 2FA and passkey panels (their plugins
     aren't in the registry), password reset by email, impersonation (see
     Rules), and panels chosen by the plugin registry, since only the admin
     plugin's are there yet.
8. (done, `feat/orchestrator`) Scoped CSS, slots, headless mode, `doctor`. What
   exists:
   - `BrandingSpec` gained `parts`, `slots` and `pages`, all optional so
     existing manifests keep their digests. The login app marks its elements
     with `data-khatm-part`, and renders the slots through the sanitizer (see
     Customization layers).
   - The console's branding screen edits part rules, the English slots (flagging
     refused markup as you type, and staying editable while the draft is
     invalid) and the headless switch, and the preview renders parts and slots.
   - `core/doctor` holds the checks: the manifest-only ones are pure, and the
     runtime ones take probes, which the orchestrator supplies (see First boot).
     The CLI reads consumers' guard manifests as YAML.
   - Tests: the sanitizer against script, event handler, `javascript:` and
     entity-encoded links; part CSS in the real browser (square card, uppercase
     button), the legal slot in two languages, and headless serving the API but
     not `/login`; doctor's checks on the portal fixture and the shipped guard
     manifests; doctor end to end, catching a guard with the wrong cookie and an
     unknown claim.
   - Not done: slots in other locales from the console (the manifest JSON takes
     them), per-OAuth-client branding, emails, a logo, and the `deploy/` part of
     the bundle, where `doctor`'s guard check would also run against rendered
     consumer manifests.
