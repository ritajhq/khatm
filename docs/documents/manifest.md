# Authoring the khatm manifest

The manifest is the one file that says how khatm should run: which database
Better Auth uses, how people sign in, which apps share the session, what the
hosted pages look like, and who the first admin is. You write the desired state;
khatm works out what has to change to get there, the way `kubectl
apply` does
for a Kubernetes manifest.

This guide covers what each field means, what khatm checks, and what applying a
change will do to a running server.

## A complete example

This is the demo manifest (`source/ship/demo/khatm/manifest.json`), a good
starting point:

```json
{
  "bootstrap": {
    "users": [{ "email": "root@example.com", "name": "Root", "role": "admin" }]
  },
  "auth": {
    "baseURL": "https://auth.khatm.lvh.me",
    "secrets": [{ "version": 1, "value": { "env": "AUTH_SECRET" } }],
    "database": { "dialect": "sqlite", "url": { "env": "DATABASE" } },
    "emailAndPassword": { "enabled": true },
    "applications": [
      {
        "kind": "first-party",
        "id": "console",
        "origin": "https://console.khatm.lvh.me"
      },
      {
        "kind": "first-party",
        "id": "service",
        "origin": "https://service.khatm.lvh.me"
      }
    ],
    "session": {
      "cookieDomain": "khatm.lvh.me",
      "introspectionURL": "http://khatm:4100/api/auth/get-session",
      "issuer": "demo",
      "claims": ["email", "name"]
    }
  }
}
```

The manifest is JSON. Unknown keys are rejected everywhere, so a typo fails
validation instead of being silently ignored.

## Top-level shape

| Key         | Required | What it is                                                                                                         |
| ----------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `auth`      | yes      | Everything Better Auth is built from. Changes here can restart the server, migrate the database or log people out. |
| `branding`  | no       | How the hosted pages look. Changes apply without a restart.                                                        |
| `bootstrap` | no       | Users created on first boot only.                                                                                  |

`auth` and `branding` are kept separate on purpose: a branding change can never
change how authentication behaves.

## Secrets: references, never values

A manifest never contains a secret's value, only where to find it:

```json
{ "env": "AUTH_SECRET" }        // read from an environment variable
{ "file": "/run/secrets/auth" } // read from a mounted file
```

So a manifest is safe to commit, diff and export. Secrets are read from the auth
container's environment or filesystem when a worker starts.

Since values aren't in the manifest, changing the value behind a reference
doesn't change the manifest. khatm still notices: at apply time it records a
fingerprint of each value (a keyed hash, never the value itself), and `plan`
reports "value changed behind `env:AUTH_SECRET`" as its own step. A changed
signing secret is destructive and needs confirmation; a changed database URL or
provider credential only restarts the worker.

## Where it runs: values from the deployment

One manifest can serve every environment, development and production alike.
Where a field says where the service runs, or who it starts with, it can name an
environment variable instead of a value:

```json
"baseURL": { "env": "AUTH_BASE_URL" }
```

| Field                                | Notes                                                           |
| ------------------------------------ | --------------------------------------------------------------- |
| `auth.baseURL`                       |                                                                 |
| `auth.session.cookieDomain`          |                                                                 |
| `auth.session.introspectionURL`      |                                                                 |
| `auth.applications[].origin`         | First-party applications                                        |
| `auth.applications[].redirectUris[]` | OAuth applications                                              |
| `bootstrap.users[].email`            | Optional: where the variable isn't set, that user isn't created |

They behave unlike secrets in three ways:

- **The manifest's digest covers the reference, not the value.** The same
  manifest has the same digest wherever it runs, and `plan` never sees the
  values. Changing one means redeploying khatm, which restarts it, and the
  active revision then runs with what the new environment holds.
- **khatm places the manifest before it uses it.** It reads every reference,
  then checks what it read the way it checks a written value: each origin must
  be exact and inside the cookie domain, and no two apps may share one. A
  variable that isn't set, or a value that doesn't fit, fails the plan with
  `unplaceable_manifest` and stops a worker from starting.
- **Their values may be shown.** `khatm doctor` lists each reference and what it
  read. The ejected `auth.ts` reads them with `Deno.env.get`, as it does
  secrets.

Two places can't read them. `khatm guard` reads them from the shell it runs in,
so set the variables for the deployment you are generating guard manifests for.
The console's branding preview runs in the browser and leaves out apps whose
origin comes from a variable.

## `auth`

### `baseURL` (required)

The public address of the auth server, as an exact origin: scheme, host and
optional port, with no path, query, trailing slash or wildcard. Better Auth
builds every URL and cookie from it and never from the request's `Host` header.

```json
"baseURL": "https://auth.ritaj.app"
```

### `secrets` (required)

Better Auth's signing secret, versioned so it can be rotated:

```json
"secrets": [
  { "version": 1, "value": { "env": "AUTH_SECRET_V1" } },
  { "version": 2, "value": { "env": "AUTH_SECRET_V2" } }
]
```

- At least one version is required, and version numbers must be unique positive
  integers.
- The highest version signs session cookies. Older versions are only used to
  decrypt data they encrypted.
- **Adding a new highest version logs everyone out**, because Better Auth
  verifies cookies with the current version only. `plan` marks it destructive.
- Removing a version is destructive too: whatever it signed is no longer valid.

### `database` (required)

Where Better Auth's tables live.

| Field     | Required | Notes                                                                   |
| --------- | -------- | ----------------------------------------------------------------------- |
| `dialect` | yes      | `postgres`, `mysql`, `sqlite` or `mssql`                                |
| `url`     | yes      | A secret reference: a connection string, or a file path for SQLite      |
| `schema`  | no       | Postgres and MSSQL only: the schema for the tables (portal uses `auth`) |

```json
"database": { "dialect": "postgres", "url": { "env": "DATABASE_URL" }, "schema": "auth" }
```

With SQLite, the database is a file both workers open during a swap. khatm turns
on WAL mode, but SQLite still suits single-host deployments only.

Pointing `database` somewhere else is destructive: the server would read and
write a different set of users.

### `emailAndPassword` (optional)

```json
"emailAndPassword": { "enabled": true, "requireVerification": false }
```

With this off and no social providers, the hosted pages have no way to sign in.
`khatm doctor` flags that.

### `signUp` (optional)

Who may create an account:

```json
"signUp": { "mode": "closed" }
```

| Mode       | What happens                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| `open`     | Anyone can register, as Better Auth does by default. This is the default.                                     |
| `closed`   | Nobody registers themselves. Accounts come from the operator (see below).                                     |
| `admitted` | A person registers by entering a code sent to their email, and only if a service of yours admits the address. |

Leave `signUp` out and the instance is open, exactly as it was before the field
existed. Any other mode is rejected.

What `closed` does:

- Better Auth refuses registration with email and password
  (`POST /api/auth/sign-up/email` answers 400) and through every social
  provider. It also refuses, at the point a user is created, any registration
  that slips past those switches (Better Auth 1.7.6 skips a provider's switch
  when its ID token is posted to `/api/auth/sign-in/social`): 403
  `SIGN_UP_CLOSED`.
- The hosted pages have no sign-up page, and the sign-in page has no link to
  one: `/signup` goes to `/login`, keeping `return_to`. With `pages: headless`
  your own apps decide what to show; the API refuses either way.
- Existing users sign in as before.

Accounts in a closed instance come from the operator, who is the only one
allowed to create them: the `bootstrap` block (on first boot), `khatm users
create <email> --name <name>` (add `--password-stdin` to give a password), or
the console's Users screen. All three go through Better Auth's admin plugin.

**`admitted`** is for a service whose customers exist before their accounts do
(a booking made them), where anyone on the internet must not be able to
register an address and claim the record behind it. It is `closed`, with one way
in: **the code sign-in**. A password or a social account doesn't prove the
person owns the address, so those can't register anyone; entering a code that
was emailed to the address does. `admitted` therefore needs two things in the
manifest, and `plan` refuses it without them:

- the `email-otp` plugin, and so a `mail` capability;
- an `admit.webhook` capability (see `hooks`) for the `admission` slot.

The reverse is refused too: an `admit.webhook` with any other mode would look
like gated registration while it is open.

For an address that has no account, khatm asks the admission service twice:
before sending a code, so it never mails codes to strangers, and where the user
is created, as defence in depth for any path that slips past. An address that
already has an account is never asked about, so people can still sign in when
the service is down. If it is down, or answers anything but yes, nobody new is
admitted.

A person who is refused sees nothing different. Asking for a code answers
exactly as it does for an admitted address, and nothing is sent. khatm also
sends one code per address per thirty seconds, counted for every address
whether or not it can sign in, so asking for codes can't flood an inbox and a
refusal on that account doesn't tell which addresses are known. The second ask
within that time gets a 429. The hosted page waits as long before it offers to
send another.

A person registered this way has a verified email. The hosted `/signup` page
and its link are gone, as with `closed`; the sign-in page is the way in.

Changing the mode is a **restart**: the new worker starts with sign-up open or
closed, and no account or session is touched. Closing sign-up does not remove
anyone who already registered. `khatm doctor` warns when an instance that has a
way to register is open.

### `sessionPolicy` (optional)

How long a session lasts, per instance: a service holding health data wants
short sessions, while its staff may want long ones.

```json
"sessionPolicy": { "expiresInSeconds": 28800, "freshAgeSeconds": 900 }
```

| Field              | Meaning                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `expiresInSeconds` | How long a session lasts without being used, 300 to a year. Better Auth renews it as it is used. Left out: seven days |
| `freshAgeSeconds`  | How long after signing in a sensitive action doesn't ask for a new sign-in, 0 (off) to a year. Left out: a day |
| `rememberedExpiresInSeconds` | How long a person who asks to be kept signed in on their device stays signed in, renewed as it is used. Left out: nobody is asked |

`freshAgeSeconds` can't be longer than `expiresInSeconds`.

With `rememberedExpiresInSeconds`, the hosted sign-in page shows "Keep me signed in on this device for N days"
(`signIn.remember`, where `{days}` is the number), unticked. Ticked, the session lasts the remembered length and its
cookie outlives the browser. Unticked, the session lasts `expiresInSeconds` from sign-in and is never renewed, and its cookie ends
with the browser: that is Better Auth's own "don't remember", which khatm applies to every way in (code, link,
password, passkey). It needs `expiresInSeconds`, and must be longer. Apps with their own pages ask by sending
`x-khatm-remember: true` with the sign-in request. An ejected file has no ask, so every session lasts `expiresInSeconds` there. Guards don't read
either, so it isn't part of the session contract. A change is a **restart**: it
applies as sessions are created or renewed, and none that exists is cut short.

### `socialProviders` (optional)

Sign-in providers by Better Auth's provider id (lowercase letters, digits and
dashes), each with its credentials as secret references:

```json
"socialProviders": {
  "github": {
    "clientId": { "env": "GITHUB_CLIENT_ID" },
    "clientSecret": { "env": "GITHUB_CLIENT_SECRET" }
  }
}
```

Each provider gets a button on the hosted sign-in page.

### `plugins` (optional)

Better Auth plugins by registry `kind`, with their options:

```json
"plugins": [
  { "kind": "username", "options": { "minUsernameLength": 3, "maxUsernameLength": 30 } }
]
```

| Kind       | Options                                                                | Adds user fields              |
| ---------- | ---------------------------------------------------------------------- | ----------------------------- |
| `username` | `minUsernameLength`, `maxUsernameLength` (positive integers, optional) | `username`, `displayUsername` |
| `email-otp` | `otpLength`, `expiresInSeconds`, `allowedAttempts`, `rateLimit` (see below) | none                          |
| `magic-link` | `expiresInSeconds`, `rateLimit` (see below)                           | none                          |
| `two-factor` | `issuer` (see below)                                                   | `twoFactorEnabled`            |
| `passkey`  | none                                                                   | none                          |

Each kind can appear only once. An unknown kind, or options that don't match its
schema, is rejected.

**`email-otp`** signs people in with a one-time code sent to their email, so
there is no password to forget. It needs a capability for the `mail` slot (see
`hooks`): `plan` refuses it without one.

| Option             | Default | Meaning                                              |
| ------------------ | ------- | ---------------------------------------------------- |
| `otpLength`        | 6       | Digits in a code, 4 to 10                            |
| `expiresInSeconds` | 300     | How long a code works, 60 to 3600                    |
| `allowedAttempts`  | 3       | Wrong codes before the code stops working, 1 to 10   |
| `rateLimit`        | Better Auth's | `{ "window": seconds, "max": requests }`       |

What is not an option is fixed on purpose: codes are stored hashed, so a copy of
the database holds none that works, and who may register comes from `signUp`,
not from the plugin. A code works once. A person who signs in by code has a
verified email, whether the account is new or already existed.

- **Open sign-up.** A code sent to an address with no account creates one when
  it is entered. The person proved they own the address, which is more than a
  password sign-up does without `requireVerification`.
- **Closed sign-up.** Codes go only to addresses that already have an account.
  Asking for one for any other address answers exactly as it does for a known
  address and sends nothing, so the form doesn't tell anyone which addresses are
  here. Entering a code for such an address is refused, and makes no account.
- **Only signing in.** The plugin can also verify an address, reset a password
  or change an email by code. khatm turns all of those off (their endpoints
  answer 404), and a code asked for any other purpose is dropped without a mail.

The mail carries `kind: "sign-in-code"` and the `code`, and no `url`. The
receiver of an `email.webhook` must not log the code.

The hosted sign-in page then offers it. With a password form too, a link
switches between them; with `email-otp` alone, the code is the form. The person
enters an email, then the code, can ask for a new code after thirty seconds, and
can go back to change the address. The words are the `signIn.code.*` messages,
which `branding.messages` overrides per locale like any other. With
`pages: headless`, an app uses Better Auth's client (`emailOtp.sendVerificationOtp`
with `type: "sign-in"`, then `signIn.emailOtp`).

**`magic-link`** signs people in with a link emailed to them. It needs a `mail` capability, like `email-otp`, and it
behaves the same way where it matters:

| Option             | Default       | Meaning                                       |
| ------------------ | ------------- | --------------------------------------------- |
| `expiresInSeconds` | 300           | How long a link works, 60 to 3600             |
| `rateLimit`        | Better Auth's | `{ "window": seconds, "max": requests }`      |

The token is stored hashed, a link works once, and a person who signs in by link has a verified email. Who may register
comes from `signUp`: with `closed`, links go only to addresses that already have an account, and any other address is
answered exactly as a known one and sent nothing; with `admitted`, also to an address the admission service admits, and
following the link registers the person. An address is sent one link (or code) per thirty seconds.

The mail carries `kind: "sign-in-link"` and the `url`, and no `code`. **The receiver of an `email.webhook` must not log
the url**: it signs the person in. A link is a plain GET, and some mail programs open links to check them before the
person does, which spends the link; if that happens to your people, use `email-otp`, whose code can't be opened
by a scanner. The hosted sign-in page offers it, with a link to switch between it, the password and the code, whichever
are on. The words are the `signIn.link.*` messages.

**`passkey`** signs a person in with their device's own lock: a fingerprint, a face, a PIN. Nothing is typed and
nothing is emailed. A passkey is added by someone already signed in, so it can't be the only way in: `plan` refuses it
without `email-otp`, `magic-link`, `emailAndPassword` or a social provider beside it. The hosted page offers "Sign in with
a passkey" when the browser can, and after a sign-in by code it offers "Use this device next time". "Not now" is
remembered on that device, so the offer doesn't come back there. A passkey is bound to the sign-in's own host
(`baseURL`), the page that asks for it, and is named after `branding.name`. It adds its table, so adding it is a
**migration**. The words are the `signIn.passkey.*` and `passkey.offer.*` messages.

**`two-factor`** asks for a code from the person's authenticator app (or a backup code) after their password.

| Option   | Meaning                                                                                     |
| -------- | ------------------------------------------------------------------------------------------- |
| `issuer` | The name the authenticator app lists the account under. Left out: `branding.name`, else `khatm` |

A person turns it on themselves, with their password (a stolen session can't), and confirms with a first code; from then
on signing in with a password alone gives no session, only a `twoFactorRedirect` that the second step completes. It adds
the `twoFactorEnabled` field, which can be a claim, and its tables, so adding it is a **migration**.

It has two limits, and `plan` refuses what breaks them:

- **It only guards sign-in by password or username.** `email-otp` and `magic-link` sign a person in without asking for
  the second factor, so it can't be installed beside them: it would look like protection and be none.
- **It needs `branding.pages: "headless"`.** The hosted pages don't ask for the second step yet, so a person who turned
  it on couldn't finish signing in on them. Your own apps call Better Auth's client (`signIn.email`, then
  `twoFactor.verifyTotp`).

You don't declare `admin`. khatm always installs it, because user administration
(ban, set role, revoke sessions) runs through it. Writing it by hand is an
error. It adds the `role`, `banned`, `banReason` and `banExpires` fields. khatm
stores the role and never checks it; idhn policies read it.

Adding a plugin is a **migration**: it can add tables or columns, which khatm
creates before the new worker takes traffic. Removing one is destructive,
because its tables stay behind unused.

### `applications` (optional)

The apps that use this auth server. Every id must be unique, lowercase letters,
digits and dashes, starting with a letter.

**First-party apps** share the session cookie, like portal's dashboard and
admin:

```json
{
  "kind": "first-party",
  "id": "dashboard",
  "origin": "https://dashboard.ritaj.app",
  "landing": true
}
```

- `origin` is an exact origin, and no two apps can share one.
- From the first-party origins, khatm derives Better Auth's `trustedOrigins`
  (CORS and CSRF) and the login page's `return_to` allowlist. An app that sends
  users to sign in with `?return_to=<its URL>` must be listed here, or users
  land on the landing app instead. That stops the login page from being an open
  redirect.
- `landing` marks where sign-in goes when there is no valid `return_to`. At most
  one app sets it. Without one, the first first-party app is used.

**OAuth apps** are services on any domain that sign users in through khatm with
OAuth 2.1 and OpenID Connect: a "Login with Ritaj" button.

```json
{
  "kind": "oauth",
  "id": "partner",
  "redirectUris": ["https://partner.example.com/callback"],
  "scopes": ["openid", "profile", "email"],
  "confidential": true,
  "clientSecret": { "env": "PARTNER_CLIENT_SECRET" }
}
```

| Field          | Notes                                                                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`           | The OAuth `client_id` the app sends                                                                                                                |
| `redirectUris` | Where codes may be sent: `https` URLs, or plain `http` on a loopback host (`localhost`, `*.localhost`, `lvh.me` and its subdomains, `127.x.x.x`, `[::1]`) for local development |
| `scopes`       | Any of `openid`, `profile`, `email`, `offline_access` (refresh tokens)                                                                             |
| `confidential` | `true` for an app with a server that can keep a secret; `false` for a browser or mobile app                                                        |
| `clientSecret` | A secret reference. Required when `confidential`, not allowed otherwise                                                                            |

What declaring one does:

- **Turns on the provider.** khatm derives Better Auth's `jwt` and
  `oauth-provider` plugins. Adding the first OAuth app is a `migration`: it
  creates the signing-key and OAuth tables.
- **Registers the client.** Better Auth keeps clients as database rows. Every
  worker brings those rows in line with the manifest before it serves, so the
  manifest is the only way to register a client. Removing an OAuth app deletes
  its client, which `plan` marks destructive.
- **Stores only a hash of the secret.** The value is read from the reference
  when a worker starts.

How an app talks to khatm, with the issuer `<baseURL>/api/auth`:

| What         | Where                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Discovery    | `<issuer>/.well-known/openid-configuration` (OpenID Connect), `/.well-known/oauth-authorization-server/api/auth` (OAuth) |
| Authorize    | `<issuer>/oauth2/authorize`                                                                                              |
| Token        | `<issuer>/oauth2/token` (confidential apps use HTTP Basic with `id` and the secret)                                      |
| User info    | `<issuer>/oauth2/userinfo`                                                                                               |
| Signing keys | `<issuer>/jwks`                                                                                                          |

PKCE is required for every app, confidential or not. Users who aren't signed in
are sent to the hosted login page. Once they sign in or sign up there, the page
sends them back to the app with a code.

For now there is no consent screen: every OAuth app is trusted the way
first-party apps are. Don't declare an app you wouldn't let read the user's
profile and email without asking.

### `session` (required)

The session contract: what resource servers, such as idhn guards, rely on to
identify a caller. Treat it as a published interface. Changing it can break
consumers, and `plan` says so.

| Field              | Required | Notes                                                                                                  |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------ |
| `cookieDomain`     | no       | The shared parent domain, multi-label (`ritaj.app`, `khatm.lvh.me`; a bare `localhost` is rejected) |
| `introspectionURL` | yes      | The **internal** `get-session` address guards call, e.g. `http://khatm:4100/api/auth/get-session`      |
| `issuer`           | yes      | The issuer guards report to policies, e.g. `portal`                                                    |
| `claims`           | yes      | User fields exposed to guards as claims, no duplicates                                                 |

About `cookieDomain`:

- Setting it turns on Better Auth's cross-subdomain cookies, so every app under
  that domain receives the session.
- `baseURL` and every first-party origin must be on that domain or one of its
  subdomains. Validation fails otherwise.
- Changing it logs everyone out.

About `claims`:

- Each claim must be a field some installed plugin provides. The core fields are
  always there: `id`, `name`, `email`, `emailVerified`, `image`, `createdAt`,
  `updatedAt`. The admin plugin always adds `role`, `banned`, `banReason` and
  `banExpires`. `username` adds `username` and `displayUsername`.
- Adding a claim needs a restart. Dropping one is destructive, since policies
  may read it.

### `hooks` (optional)

Named behaviors from a capability registry, standing in for the callbacks
`betterAuth()` would otherwise take as code. Each one fills a **slot**, and a
slot is filled at most once:

```json
"hooks": [{ "name": "email.smtp", "params": { "host": "mail.internal", "from": "Clinic <hi@clinic.example>" } }]
```

| Capability      | Slot   | What it does                                                                         |
| --------------- | ------ | ------------------------------------------------------------------------------------ |
| `email.smtp`    | `mail` | khatm writes the email and hands it to an SMTP server                                |
| `email.webhook` | `mail` | khatm posts a signed request to a service of yours, which writes and sends the email |
| `admit.webhook` | `admission` | khatm asks a service of yours whether an address may register (`signUp.mode: "admitted"`) |

An unknown name, parameters that don't fit, two capabilities for one slot, and a
feature that needs a slot nothing fills (`requireVerification` with no `mail`
capability) are all refused by `plan`, before anything is applied.

Where a parameter below says _value or reference_, write the value, or
`{ "env": "NAME" }` / `{ "file": "/path" }` to read it where the worker runs.
A reference is read when the worker starts and fingerprinted like a secret:
`plan` reports "value changed behind ref X" and `doctor` reports one that
resolves to nothing. Adding, removing or changing a capability is a **restart**.

**`email.smtp`**

| Parameter  | Meaning                                                                     |
| ---------- | --------------------------------------------------------------------------- |
| `host`     | The SMTP server (value or reference)                                        |
| `port`     | Left out: 587, or 465 with `secure` (value or reference)                    |
| `secure`   | TLS from the first byte. Left out, the connection upgrades if the server can |
| `user`     | Reference. Goes with `password`                                             |
| `password` | Reference. Goes with `user`                                                 |
| `from`     | The sender: an address, or `Name <address>`                                 |

The emails are plain English for now: one for confirming an address, one for a
password reset, each with the link and how long it works.

**`email.webhook`**

| Parameter | Meaning                                                  |
| --------- | -------------------------------------------------------- |
| `url`     | Where to post (value or reference)                       |
| `secret`  | Reference. The key the request is signed with            |

khatm `POST`s `application/json`:

```json
{
  "id": "6f1c…",
  "kind": "verify-email",
  "to": "ada@example.com",
  "url": "https://auth.example.com/api/auth/verify-email?token=…",
  "expiresInSeconds": 3600,
  "locale": "it-IT",
  "service": "Clinic"
}
```

`kind` is `verify-email`, `reset-password`, `sign-in-code` or `sign-in-link`. `locale` is the first language the
person's browser asked for, and is left out when it asked for none. `service` is
`branding.name`. `id` is new for every send, so the receiver can deduplicate.

The request carries `x-khatm-timestamp` (Unix seconds) and `x-khatm-signature`,
`sha256=` and the hex HMAC-SHA256 of `<timestamp>.<body>` under `secret`. The
receiver recomputes it, compares without stopping at the first difference, and
refuses a timestamp more than five minutes from its clock. `WebhookSignature` in
`@khatm/auth` does both sides. Any 2xx means accepted. khatm waits five seconds,
follows no redirect and doesn't retry.

The link is a credential: **the receiver must not log it.** khatm never logs
it either, and neither failure nor success shows it in an error.

**`admit.webhook`**

| Parameter | Meaning                                       |
| --------- | --------------------------------------------- |
| `url`     | Where to post (value or reference)            |
| `secret`  | Reference. The key the request is signed with |

khatm `POST`s `{ "email": "ada@example.com" }`, signed exactly as
`email.webhook` is (same headers, same five-minute window), and admits the
address only on a 2xx answer of `{ "admitted": true }`. Any other status, any
other body, no answer in five seconds, a redirect or a refused connection is
no: it fails closed. Check the signature before answering, and don't answer for
a request without one. For InfinityDoc's patients the service answers yes when
the address is a verified contact of a customer.

**A send isn't awaited.** These emails only go out for an address that has an
account, so waiting for the mail service would tell whoever asks which addresses
do. The request answers the same either way, and a mail that wasn't accepted is
logged as `mail.failed kind=<kind>` with the error, never the mail.

With `requireVerification`, a new account gets its email, can't sign in until
the link is followed, and is signed in by following it. Trying to sign in sooner
sends the link again. Password reset works through Better Auth's
`/api/auth/request-password-reset` and `/reset-password`; the hosted pages have
no screen for it yet.

## `branding`

All optional. Every branding change is **hot**: it applies without a restart.

```json
"branding": {
  "name": "Ritaj",
  "tokens": { "primary": "oklch(0.55 0.2 260)", "radius": "0.75rem" },
  "messages": { "en": { "signIn.title": "Welcome back" } },
  "parts": { "card": { "box-shadow": "none" } },
  "slots": { "en": { "footer": "<small>© Ritaj · <a href=\"/terms\">Terms</a></small>" } }
}
```

| Field      | What it does                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | The service's name on the pages, up to 60 characters. Left out, none is shown.                                                                           |
| `tokens`   | Design tokens, applied as CSS custom properties `--<name>`.                                                                                              |
| `messages` | Copy overrides per locale, keyed by message id.                                                                                                          |
| `parts`    | Scoped CSS: declarations per named part of the page.                                                                                                     |
| `slots`    | Sanitized HTML per locale for the header, footer and legal areas.                                                                                        |
| `pages`    | `hosted` (default) serves the sign-in pages. `headless` serves none: your own apps build them with the Better Auth client, and khatm keeps only the API. |

**Tokens.** Names are lowercase words joined by dashes. The pages use
`background`, `foreground`, `card`, `card-foreground`, `primary`,
`primary-foreground`, `muted`, `muted-foreground`, `accent`,
`accent-foreground`, `destructive`, `border`, `input`, `ring` and `radius`.

Values end up in a stylesheet, so they must be plain CSS values, up to 200
characters, with no braces, semicolons, angle brackets, backslashes, comments,
`url(`, `@import` or `expression(`.

**Messages.** Ids include `signIn.title`, `signIn.description`, `signIn.submit`,
`signIn.failed`, `signUp.title`, `signUp.submit`, `error.back` and the field
labels `email`, `password`, `name`, `username`. The full list is in
`source/apps/login/src`.

**Parts.** You can style only these parts, which never get renamed: `page`,
`brand`, `card`, `header`, `title`, `description`, `content`, `form`, `field`,
`label`, `input`, `submit`, `social`, `provider`, `alert`, `switch`,
`slot-header`, `slot-footer`, `slot-legal`.

Property names are lowercase CSS properties, or custom properties such as
`--radius`. Values follow the token rules.

**Slots.** `header`, `footer` and `legal`, up to 4000 characters each. Only `a`,
`b`, `br`, `em`, `i`, `li`, `ol`, `p`, `small`, `span`, `strong` and `ul` are
allowed, and the only attribute is `a`'s `href`.

Links must be `http(s)://`, `mailto:` or a same-site path. Anything the
sanitizer would drop fails validation, so what you wrote is what appears. The
page picks the visitor's locale the same way as for `messages`, falling back to
`en`.

## `bootstrap`

Users to create the first time a revision with this block goes live, such as the
first admin:

```json
"bootstrap": {
  "users": [{ "email": "root@example.com", "name": "Root", "role": "admin" }]
}
```

- `email` and `name` are required; `role` is optional.
- It runs once. After it succeeds, later edits to the block are ignored, so it
  isn't part of the manifest's digest and never shows up in `plan`.
- Users are created **without a password**. Set one over the control socket:

  ```sh
  printf '%s' "$PASSWORD" | docker exec -i khatm khatm users set-password root@example.com
  ```

## What khatm adds for you

Some Better Auth settings are derived from what you wrote, so they can't fall
out of sync:

| Derived setting                                                                       | From                            |
| ------------------------------------------------------------------------------------- | ------------------------------- |
| `trustedOrigins`                                                                      | first-party application origins |
| Login page `return_to` allowlist and landing app                                      | first-party applications        |
| `advanced.crossSubDomainCookies`                                                      | `session.cookieDomain`          |
| The `admin` plugin                                                                    | always on                       |
| The `jwt` and `oauth-provider` plugins, and turning off the jwt plugin's own `/token` | any OAuth application           |

`plan` lists changes to derived settings as `derived[...]` steps, so you can see
the knock-on effect of an edit.

## What a change will do

`plan` compares your manifest with the running one and rates every step. The
most disruptive step sets the impact of the whole apply.

| Impact        | Meaning                                                                        | Typical causes                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `hot`         | Applies with no restart                                                        | Any `branding` change                                                                                                          |
| `restart`     | A new worker starts and takes over with no sessions dropped                    | New claims, new applications, a new `baseURL`, opening or closing sign-up, most `auth` edits                                   |
| `migration`   | The database is migrated before the new worker takes traffic                   | Adding a plugin, adding the first OAuth app                                                                                    |
| `manual`      | An operator must act first; `plan` says what                                   | Data checks Better Auth needs before an upgrade                                                                                |
| `destructive` | Logs people out, breaks consumers or orphans data; needs explicit confirmation | Rotating the signing secret, changing `cookieDomain` or `database`, dropping a claim, removing a plugin, removing an OAuth app |

Every apply runs as a blue/green swap: the new worker has to start and pass
health checks before traffic moves to it. If it doesn't, the old one keeps
serving.

## Applying a manifest

Validate a draft before applying it:

```sh
khatm doctor manifest.json
```

This checks the manifest the way this installation would run it: missing
secrets, pending migrations, a sign-in page with no sign-in method, open
sign-up, a cookie strategy that guards can't use. Add `--guard <file.yaml>` to check consumers'
idhn guard manifests against it.

Then apply it:

```sh
khatm plan manifest.json                 # what would change, and how disruptive it is
khatm apply manifest.json --reason "…"   # apply; add --yes for destructive changes
khatm status                             # which revision is serving
khatm rollback <revision> --yes          # apply an earlier revision's manifest again
```

The CLI talks to the orchestrator over its Unix socket, so run it inside the
container (`docker exec khatm khatm …`).

A manifest can also be applied on start: set `KHATM_MANIFEST` to its path, and
`KHATM_CONFIRM=true` to allow destructive changes. The demo deployment does
this. If that manifest is already the running one, nothing happens.

Every apply records a **revision**: the manifest, who applied it, when and why.
Two manifests with the same content have the same digest, so a revision can
always be compared with an exported or committed manifest. A rollback is a new
revision whose manifest equals an older one.
