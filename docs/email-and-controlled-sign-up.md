# Email, one-time codes and controlled sign-up

Design note · Nov 27, 2026 · draft

**Status.** Build steps 1 to 5 are implemented: `signUp` with `open`, `closed`
and `admitted`; the capability registry with `email.webhook`, `email.smtp` and
`admit.webhook`; `email-otp` and the hosted code screen; `sessionPolicy`. Of what
was under *Later*, `magic-link` and `two-factor` are in too. See the *As built*
notes under each, and the build order.

## Purpose

khatm signs in staff today: people an operator created, with a password. A
consumer whose *customers* sign in has three needs khatm can't meet yet:

1. **Verified email.** The consumer maps a sign-in to its own record (a
   customer, a patient) by email, so `emailVerified` has to mean something.
2. **No password to forget.** These users sign in a few times a year. A
   one-time code sent to their email is the credential that fits, and the
   inbox is the real key anyway: a password reset is an emailed code.
3. **Sign-up only for people the consumer already knows.** The records exist
   before the account does (a booking made them). Anyone on the internet must
   not be able to register an address and claim someone else's record.

The worked example is InfinityDoc's patient area: a second khatm instance for
patients, next to the staff one. This note is about khatm only; what the
consumer does with the claims is its own business.

## What exists today

Read from the code, at `8a4dec5` and Better Auth 1.7.6.

| Finding | Where |
| --- | --- |
| `createAuth` passes Better Auth no email callback: no verification, reset, one-time code or magic link can be sent. `requireVerification: true` is accepted by the manifest and can't work. | `core/auth/create-auth.ts` |
| `hooks` is in the manifest, but any entry throws `UnknownCapabilityError` when a worker starts. The handoff plans `email.smtp`, `email.resend` and `webhook.post`; none exists. | `create-auth.ts`, `docs/handoff.md` |
| One authorable plugin kind, `username`. `admin`, `jwt` and `oauth-provider` are derived. | `core/registry/plugins.ts` |
| `emailAndPassword` has only `enabled` and `requireVerification`. There is no way to turn sign-up off, and the hosted pages serve `/signup`. | `core/spec/auth-spec.ts`, `apps/login/main.tsx` |
| No session lifetime or freshness setting in the manifest. | `core/spec/auth-spec.ts` |
| Claims are user fields from installed plugins only. | `core/registry/registry.ts` |
| `email-otp`, `magic-link`, `phone-number`, `two-factor` ship in `better-auth`. `passkey` does not: it would be a new dependency. | `better-auth@1.7.6/dist/plugins` |
| `session.cookiePrefix` exists, precisely so two auth servers whose cookies reach the same hosts can coexist. | `core/spec/session-contract.ts` |

Consequence worth stating: **today even password sign-in is unsafe for
customers.** Emails can't be verified, sign-up is open, so someone can register
an address before its owner does.

## Non-goals

- Running consumer code. Callbacks stay named capabilities from a registry,
  never code in the manifest (a standing rule).
- SMS, passkeys, two-factor, breached-password checks, CAPTCHA. They fit the
  same shape and are listed under Later.
- Provisioning or importing users.
- Authorization: what a signed-in customer may see stays with idhn.

## Design

Four pieces. Each is useful alone, and each is the smallest thing that unlocks
the next.

### 1. Capabilities: how khatm sends email

A capability is a named behaviour with validated parameters that fills a
**slot**, a callback Better Auth would otherwise take as code.

```ts
interface CapabilityDefinition {
  name: string                    // 'email.webhook'
  slot: 'mail' | 'admission'
  params: z.ZodType               // secrets as SecretRef, deployment values placeable
}
```

`hooks` keeps its shape (`{ name, params }`). Resolution moves from worker start
to `plan`, like plugins: an unknown name, bad params, two capabilities for one
slot, or a feature that needs a slot nothing fills is an
`UnresolvableManifestError`, so the operator learns it before applying.

**`mail` slot.** Needed when any of these is on: `requireVerification`,
password reset, `email-otp`, `magic-link`. It feeds Better Auth's
`sendVerificationEmail`, `sendResetPassword`, `emailOTP.sendVerificationOTP`
and `magicLink.sendMagicLink`.

**`email.webhook`** is the first mail capability. khatm doesn't render or send
the email: it tells the consumer to, so wording, language and provider stay
where they already live (InfinityDoc's messaging service renders in four
languages and picks the provider).

```json
{ "name": "email.webhook",
  "params": { "url": { "env": "MAIL_WEBHOOK_URL" },
              "secret": { "env": "MAIL_WEBHOOK_SECRET" } } }
```

Request, `POST` with `content-type: application/json`:

```json
{ "id": "…", "kind": "sign-in-code", "to": "ada@example.com",
  "code": "482913", "expiresInSeconds": 300,
  "locale": "it", "service": "InfinityDoc" }
```

| Field | Notes |
| --- | --- |
| `kind` | `sign-in-code`, `verify-email`, `reset-password`, `magic-link` |
| `code` / `url` | One of them, by kind |
| `locale` | From the request's `Accept-Language`, else the branding's first locale |
| `service` | `branding.name`, so the email can say who it is from |
| `id` | Unique per send; the consumer deduplicates on it |

Headers: `x-khatm-timestamp` and `x-khatm-signature: sha256=<hex>`, an HMAC of
`timestamp.body` under `secret`. The receiver rejects timestamps older than five
minutes. Any 2xx means accepted; anything else, or no answer in five seconds,
throws inside the Better Auth callback, so the user sees "the code could not be
sent" and can ask again. No retries inside khatm: a code is cheap to resend and
a late one is worse than none. The code and the URL are never logged.

The secret goes through the existing fingerprint mechanism, so a changed value
behind `MAIL_WEBHOOK_SECRET` shows in `plan`.

`email.smtp` (khatm renders with the branding tokens, as the handoff says) is
the second implementation of the same slot; nothing else changes.

**As built** (step 2). What differs from the text above:

- **Both capabilities exist.** `email.smtp` came with the webhook, because a
  demo needs to show mail with no consumer service behind it (the demo runs
  Mailpit). It writes plain English emails with the link and how long it works;
  branding tokens and locales are not applied yet.
- **Parameters are values or references.** A deployment-specific parameter
  (`url`, `host`, `port`) is a literal or `{ env }` / `{ file }`, read when the
  worker starts and fingerprinted like a secret, so `plan` shows a change
  without showing the value. `Placement` isn't involved, which keeps it one
  mechanism. `secret`, `user` and `password` are references only.
- **Only the link, for now.** The two mails Better Auth sends today are
  `verify-email` and `reset-password`, and both carry `url`. `code` arrives with
  `email-otp`.
- **A send isn't awaited**, so a reset request answers alike for an address with
  no account and for one with. A refusal is logged as `mail.failed kind=…` with
  the error and never the mail. The note's "the user sees the code could not be
  sent" holds for `email-otp`, where the user already exists; revisit there.
- **Verification.** With `requireVerification`, signing in before verifying is
  refused and sends the link again, and following the link signs the person in.
- **Resolution is at `plan` time**: an unknown name, bad parameters, two
  capabilities for one slot, and `requireVerification` with no `mail` capability
  are `UnresolvableManifestError`s. The worker still refuses a name it has no
  code for (`UnknownCapabilityError`), in case a registry is ahead of a worker.
- **Not built:** the doctor errors beyond what resolution gives (a `mail`
  capability that nothing uses is not flagged), `Accept-Language` as the only
  source of `locale`, and hosted screens for password reset.

### 2. Sign-up control

A new `auth.signUp`:

```json
"signUp": { "mode": "admitted" }
```

| Mode | Behaviour |
| --- | --- |
| `open` | As today. The default, so no existing manifest changes meaning. |
| `closed` | Nobody registers themselves. Users come from `bootstrap` or the admin operations. Maps to `disableSignUp: true` on `emailAndPassword`, every social provider, `email-otp` and `magic-link`, and a refusal where users are created (below); the hosted `/signup` redirects to `/login` and the sign-in page has no sign-up link. |
| `admitted` | An unknown email may register only if the **`admission` slot** says so. |

**Built (step 1): `open` and `closed`; step 4 added `admitted`.** `auth.signUp`
is optional and absent means `open`, applied where it is read and not by a
schema default, so a
manifest that never mentions it keeps the digest it had. A change is `restart`.
What was found while building it, against Better Auth 1.7.6:

- `emailAndPassword.disableSignUp` makes `POST /sign-up/email` answer 400
  `EMAIL_PASSWORD_SIGN_UP_DISABLED`; existing users still sign in.
- A social provider's `disableSignUp` is read when the browser returns from the
  provider, **but not when a provider's ID token is posted to
  `/sign-in/social`**: that path creates the user anyway, and the client can
  even send `requestSignUp: true`. So `closed` also installs
  `databaseHooks.user.create.before`, which refuses (403 `SIGN_UP_CLOSED`) any
  user created inside a request except the admin plugin's `/admin/create-user`
  (what `bootstrap`, `khatm users create` and the console use). Creation outside
  any request, such as khatm making its service user at start, is not refused.
  The same hook is where `admitted` will ask the admission slot; it needs the
  same two exemptions.
- `user.validateUserInfo` (new in 1.7) also sees the method that created a user
  (`admin`, `oauth`, `email-password`, ...), but it throws when there is no
  request, which would stop khatm creating its service user, so the database
  hook is used instead.
- Only `closed` adds anything to the Better Auth options: an open instance is
  built exactly as before.

**`admit.webhook`** fills the `admission` slot: khatm `POST`s
`{ "email": "ada@example.com" }`, signed as above, and expects
`{ "admitted": true }`. Anything else, including a failure, is "no": it fails
closed. For InfinityDoc the receiver asks the accounts service whether the email
is a verified contact of a customer.

Where it is enforced matters, because of how a code sign-in works: Better Auth
stores the code and calls `sendVerificationOTP` *before* the user exists, and
creates the user when the code is verified. Gating only at user creation would
let anyone make khatm email codes to arbitrary addresses. So the check sits in
two places:

1. **Before sending** (in the `mail` callback for `sign-in-code`): for an
   unknown email, ask admission; if refused, send nothing.
2. **At user creation** (`databaseHooks.user.create.before`), as defence in
   depth for any other path.

Required properties, each a test:

- **No enumeration.** Admitted, known, unknown and refused emails get the same
  response, with no difference a client can measure by status or body.
- **No mail bombing.** One code per address per cooldown, and Better Auth's
  rate limit on, with the plugin's `rateLimit` options exposed.
- **Verified means verified.** A user created or signed in through a code has
  `emailVerified: true`. To confirm against Better Auth 1.7.6 in the first test
  rather than assume.

Each admission decision that creates a user is one audit entry, actor
`admission`, like every other data-plane write.

**As built** (step 4). What differs from the text above:

- **`admitted` is `closed` with one way in, the code sign-in.** A password or a
  social account registers someone without proving they own the address, which
  is the whole attack (register an address before its owner and claim their
  record). So password and social sign-up are switched off exactly as in
  `closed`, and `email-otp` is the only path that creates a user. The registry
  refuses `admitted` without the `email-otp` plugin and without an `admission`
  capability, and refuses an `admission` capability under any other mode, since
  an operator who forgot the mode would believe registration is gated.
- **Both places are enforced**, as designed. Before sending: for an address with
  no account, the sender asks admission and mails nothing if it is refused. At
  creation: `databaseHooks.user.create.before` admits a user created by
  `/sign-in/email-otp` only if admission says yes, and keeps its two exemptions.
  A test makes a code for a refused address with the server-only
  `createVerificationOTP`, as if it had slipped past, and creation refuses it.
- **An address with an account is never asked about**, so a consumer that is
  down stops new registrations and nothing else.
- **The check runs after the response.** `email-otp` awaits `sendVerificationOTP`
  unless Better Auth is given a background handler, so asking admission inside it
  would make an unknown address take longer than a known one. The sender answers
  at once and does the asking and the sending behind it.
- **The cooldown is khatm's own, in front of Better Auth.** Better Auth makes a
  new code for every request, so a refused or throttled mail would leave the
  person with a code that no longer works. Found while building this: **Better
  Auth's rate limiter is on only when `NODE_ENV` is `production`**, and keys on
  the client's IP, which behind khatm's proxy needs `advanced.ipAddress`
  configured. khatm sets neither, so for now `plugin.rateLimit` does nothing
  unless the worker runs with `NODE_ENV=production`. The cooldown is thirty
  seconds, per address, counted for every address whether or not it can sign in,
  in memory and per worker. The `rateLimit` option is kept for when the limiter
  is on.
- **Audit entries are not built.** The worker has no audit log; the orchestrator
  does, and an admission decision happens in the worker. It needs a channel back
  (the worker's stdout, or a call to the orchestrator) and is left for a
  separate step.
- **Eject** writes `admitted` as `closed`: the admission service is a
  capability with no plain equivalent, and nobody registering is the safe side.
- **A hosted `/signup`** is gone for `admitted`, as for `closed`.

### 3. The `email-otp` plugin

A new authorable kind, with the options a consumer needs and nothing that would
weaken it:

| Option | Default | Notes |
| --- | --- | --- |
| `otpLength` | 6 | 4 to 10 |
| `expiresInSeconds` | 300 | 60 to 3600 |
| `allowedAttempts` | 3 | Wrong codes before the code dies |
| `rateLimit` | Better Auth's | `{ window, max }` |

`storeOTP` is fixed to `hashed` and not authorable. `disableSignUp` comes from
`auth.signUp`, not from the plugin, so there is one place to say it. The kind
adds no user fields. Adding it is a `migration` step, as for any plugin.

Plugin factories now receive the resolved capabilities, so
`FACTORIES['email-otp'](options, capabilities)` builds `sendVerificationOTP`
from the `mail` slot. Registry resolution refuses the plugin when the slot is
empty.

**Hosted pages.** `hasSignInMethod` counts `email-otp`. With it on, the sign-in
page asks for the email, then the code (resend after a cooldown, a clear
message on a wrong or expired code). New message ids under `signIn.code.*`, all
brandable and localisable like the rest. With `pages: headless`, an app uses
Better Auth's client (`emailOtp.sendVerificationOtp`, `signIn.emailOtp`).

`magic-link` is the same shape (`sendMagicLink`, `disableSignUp`) and comes
after, if a link is wanted next to a code.

**As built** (step 3). What differs from the text above:

- **Confirmed against Better Auth 1.7.6**, in tests: a person who signs in by
  code has `emailVerified: true`, new or existing; with `disableSignUp`, asking
  for a code for an unknown address answers exactly as for a known one and sends
  nothing; a code works once; after `allowedAttempts` wrong codes the right one
  is refused (403); stored codes are hashed.
- **Only `sign-in` codes are mailed.** The plugin also serves verifying an
  address, resetting a password and changing an email by code. khatm turns those
  endpoints off (`disabledPaths`, so they answer 404), and the sender drops a
  code asked for any other `type` without a mail.
- **The factory gets a `PluginContext`** (`mail`, `signUp`) rather than the
  resolved capabilities: `buildPlugin(kind, options, context)`. `PluginDefinition`
  gained `requires`, which is how registry resolution refuses `email-otp` with
  the `mail` slot empty. `SignUpGate.emailOtp` applies `disableSignUp`, so the
  gate is still the one place that says it.
- **Not awaited**, like the link mails. Better Auth recommends it for the same
  reason, and runs `sendVerificationOTP` in the background itself.
- **The page** shows the code form alone when there is no password, and a link
  between the two when there is. Resend waits thirty seconds. Eleven new
  `signIn.code.*` messages. `hasSignInMethod` counts the plugin, and `doctor`
  stops saying nobody can sign in.
- **Eject** emits `emailOTP` with the options, `storeOTP: 'hashed'` and
  `disableSignUp` when closed, and a sender that throws until the person who
  ejected writes it, since the mail capability has no plain equivalent.
- **Not built:** the OTP length isn't known to the page (it takes 4 to 10
  digits), and a per-locale code mail from `email.smtp` (English only).

### 4. Session policy

```json
"sessionPolicy": { "expiresInSeconds": 1209600, "freshAgeSeconds": 900 }
```

Maps to Better Auth's `session.expiresIn` and `session.freshAge`. Customers with
health data want short sessions; staff may want long ones, hence per instance.
Both optional; unset keeps Better Auth's defaults. It is not part of the
session contract (guards don't read it), so a change is `restart`, not
`destructive`.

**As built** (step 5). As designed: `auth.sessionPolicy` is optional, an
absent field changes nothing and keeps the digest, both fields are bounded
(300 seconds to a year; 0 to a year, since 0 turns freshness off), and a
freshness longer than the lifetime is refused. A change is `restart` with a
reason that says what it does to sessions that exist: Better Auth applies a
lifetime when a session is created or renewed, so shortening it cuts none short.
Eject writes `session: { expiresIn, freshAge }`. A test reads a session's
`expiresAt` with and without a policy.

Freshness is not enough on its own: a guard can't see it. **Proposed, not
designed here:** a claim `authTime` (the session's creation time) that idhn
policies can compare with the clock to require a recent sign-in for sensitive
actions. It needs a look at how guards read claims from `get-session`; see Open
questions.

## `doctor` and `plan`

New `khatm doctor` findings:

| Finding | Severity |
| --- | --- |
| `requireVerification`, `email-otp` or `magic-link` with no `mail` capability | error |
| `signUp.mode: admitted` with no `admission` capability | error |
| `signUp.mode: open` | warning: anyone can register; guards decide what they may do, but accounts accumulate and unverified emails exist. **Built**, shown only when something could register (email and password on, or a social provider) |
| `signUp.mode` not `closed` and `emailVerified` not among the session claims | warning: a consumer mapping by email can't tell verified from not. Not built yet |

`plan` impacts:

| Change | Impact |
| --- | --- |
| Add or change a capability | `restart` |
| Remove a capability something still needs | resolve error, not a plan |
| Add `email-otp` | `migration` |
| `signUp.mode` | `restart` (built: Better Auth's options and the hosted pages' config are both read when a worker starts, and no account or session is touched) |
| `sessionPolicy` | `restart` |
| Capability secret value changed | the existing "changed behind a reference" step |

## Worked example: InfinityDoc patients

A second khatm instance, `khatm-patients`, next to the staff one:

```json
{
  "auth": {
    "baseURL": { "env": "AUTH_BASE_URL" },
    "database": { "dialect": "postgres", "url": { "env": "DATABASE_URL" }, "schema": "auth_patients" },
    "plugins": [{ "kind": "email-otp", "options": { "otpLength": 6, "expiresInSeconds": 300 } }],
    "hooks": [
      { "name": "email.webhook", "params": { "url": { "env": "MAIL_WEBHOOK_URL" }, "secret": { "env": "MAIL_WEBHOOK_SECRET" } } },
      { "name": "admit.webhook", "params": { "url": { "env": "ADMIT_WEBHOOK_URL" }, "secret": { "env": "ADMIT_WEBHOOK_SECRET" } } }
    ],
    "signUp": { "mode": "admitted" },
    "sessionPolicy": { "expiresInSeconds": 86400, "freshAgeSeconds": 900 },
    "applications": [{ "kind": "first-party", "id": "patient", "origin": { "env": "PATIENT_ORIGIN" }, "landing": true }],
    "session": {
      "cookiePrefix": "patient",
      "introspectionURL": "http://khatm-patients:4100/api/auth/get-session",
      "issuer": "infinitydoc-patients",
      "claims": ["email", "emailVerified", "name"]
    }
  }
}
```

Its idhn guards read the cookie `__Secure-patient.session_token`; the staff
guards keep reading `__Secure-better-auth.session_token`, so the two never
mix. Password sign-in isn't declared (`emailAndPassword` absent): a code is the
credential. The staff instance takes `signUp: { "mode": "closed" }`, which also
fixes its open `/signup` today.

## Security notes

- Both webhooks are operator-authored URLs, never user input, so no SSRF
  surface; they are meant for the private network, and TLS is on the operator
  when they aren't.
- Signatures cover a timestamp, so a captured request can't be replayed later.
- The admission check fails closed. If the consumer is down, nobody new can
  register, and existing users still sign in with a code, since a known user
  needs no admission.
- Codes are stored hashed, expire, and die after `allowedAttempts`.
- The code and URL are in the webhook body only. The consumer must not log
  them; say so in the contract it publishes.

## Tests

- **Unit.** Capability params; resolve errors (unknown name, two for a slot,
  missing slot, plugin without a slot); signing and timestamp window;
  `createAuth` builds the callbacks.
- **Against Better Auth, with a fake receiver.** Ask for a code, receive it,
  verify it, get a session cookie with the prefix; wrong code, expired code,
  attempts exhausted; admitted and refused emails answer alike; `closed` serves
  no `/signup` and refuses a sign-up call; `emailVerified` is true afterwards.
- **Playwright**, extending the existing hosted-page test: the two-step code
  screen, in English and Italian, with no console errors.
- **`doctor`**: each finding above, with a manifest that triggers it.

## Build order

1. **`signUp: closed`** and the doctor warning. Small, no new dependency, and
   it fixes the staff instance on its own. **Done** (`open` and `closed`; the
   `emailVerified` doctor warning is left for later).
2. **Capability registry** with `email.webhook`, resolution at plan time, the
   `mail` slot, and the doctor errors. **Done**, with `email.smtp` too; see
   *As built* under Capabilities.
3. **`email-otp`** plugin and the hosted code screen. **Done**; see *As built*
   under *The `email-otp` plugin*.
4. **`admitted`** with `admit.webhook`, once 2 and 3 work. **Done**; see *As
   built* under *Sign-up control*.
5. **`sessionPolicy`.** **Done**; see *As built* under *Session policy*.

**Also built, from *Later*:** `magic-link` and `two-factor`.

- `magic-link` is `email-otp`'s twin: `requires: mail`, a hashed token, `disableSignUp` from the gate, the same
  admission checks (`admitted` allows a link to register, since following it proves the inbox, and the creation
  hook admits `/magic-link/verify` as it does `/sign-in/email-otp`), and the same per-address cooldown. Better Auth
  calls `sendMagicLink` for every request, with no user lookup, so the gate decides in the sender, after the response.
  The mail kind is `sign-in-link`. The hosted page switches between password, code and link.
- `two-factor` is TOTP and backup codes. Better Auth's hook for it only runs on `/sign-in/email`,
  `/sign-in/username` and `/sign-in/phone-number`, so a code or link sign-in skips it: the registry refuses it
  beside `email-otp` and `magic-link`. The hosted pages have no second step, so it is refused unless
  `branding.pages` is `headless`. These are `PluginDefinition.excludes` and `headlessBecause`.
- **Left out on purpose:** `anonymous` (creates users outside the sign-up gate), `phone-number` (needs an SMS
  capability that doesn't exist), `passkey` (a separate package, and a page of its own), `bearer`, `multi-session`
  and `organization` (they change what guards read from the session), and the rest, for lack of a use.

Later: `passkey` (adds `@better-auth/passkey`), `phone-number` with an `sms.*`
capability for customers who have only a phone, a second step for `two-factor`
on the hosted pages, `authTime`.

## Open questions

1. ~~**Webhook first, or SMTP first?**~~ Both. The webhook is what
   consumers like InfinityDoc use, and SMTP is what the demo and any consumer
   without a mail service of its own use.
2. **Locale.** `Accept-Language` of the request, or a locale chosen on the
   sign-in page and passed through? The consumer's customers may prefer a
   language that differs from their browser's.
3. ~~**Admission as a slot or as a user-creation hook?**~~ A slot, as built.
   Revisit if a second use appears.
4. **`authTime`.** How idhn guards map a claim from `get-session`'s session
   object, as opposed to the user object, needs checking before it is promised.
5. **Phone-only customers.** A customer may have no email. The `phone-number`
   plugin and an SMS capability are the answer; their cost per sign-in decides
   whether it is worth it.
6. ~~**Better Auth's behaviour for an unknown email at the send step**~~
   Found for password reset (1.7.6): the response is the same for an address with
   no account, and nothing is sent. The same holds for `email-otp` with sign-up
   closed.
