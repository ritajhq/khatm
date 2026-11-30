export { type Auth, createAuth, type CreatedAuth } from './create-auth.ts'
export { UnknownCapabilityError } from './capabilities.ts'
export { Admission, WebhookAdmission } from './admission.ts'
export { type Mail, Mailer, type MailKind, MailNotSentError } from './mail.ts'
export { MailText } from './mail-text.ts'
export { SmtpMailer } from './smtp-mailer.ts'
export { WebhookMailer } from './webhook-mailer.ts'
export { WebhookSignature } from './webhook-signature.ts'
export {
  ensureSchema,
  type OpenDatabase,
  openDatabase,
  UnsupportedDialectError,
} from './database.ts'
export {
  type MigrationPlan,
  planMigrations,
  runMigrations,
} from './migrations.ts'
export { betterAuthVersion } from './version.ts'
export {
  buildPlugin,
  type PluginContext,
  PluginNeedsMailError,
  UnknownPluginError,
} from './plugins.ts'
export {
  fingerprint,
  fingerprintSecrets,
  processSecrets,
  resolveAllSecrets,
  resolveSecret,
  type SecretSource,
  tryResolveSecret,
  UnresolvedSecretsError,
} from './secrets.ts'
export {
  type AdminAccount,
  Administration,
  AdminRejectedError,
  type AdminSession,
  type AdminUser,
  ProtectedUserError,
  UnknownUserError,
} from './administration.ts'
export { OAuthClients } from './oauth-clients.ts'
export { OAuthDiscovery } from './oauth-discovery.ts'
export { ClientSecretHash } from './client-secret.ts'
