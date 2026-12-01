import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/index.ts'
import { type FormEvent, useState } from 'react'
import { type MessageId, offersSignUp, safeReturnTo } from '@khatm/pages'
import {
  authClient,
  canUsePasskeys,
  continueAfterSignIn,
  rememberHeaders,
} from '../lib/auth-client.ts'
import { PasskeySignIn } from '../components/passkey-sign-in.tsx'
import { Remember } from '../components/remember.tsx'
import { usePage } from '../lib/context.tsx'
import { Layout } from '../components/layout.tsx'
import { Field } from '../components/field.tsx'
import { SocialButtons } from '../components/social-buttons.tsx'
import { SignInCode } from './sign-in-code.tsx'
import { SignInLink } from './sign-in-link.tsx'

/** The ways in the page can offer besides a social provider. */
type Method = 'password' | 'code' | 'link'

/** What a button that switches to each says, by message id. */
const SWITCH_TO: Record<Method, MessageId> = {
  password: 'signIn.code.usePassword',
  code: 'signIn.code.use',
  link: 'signIn.link.use',
}

export function SignIn() {
  const { config, t } = usePage()
  const search = globalThis.location.search
  const returnTo = safeReturnTo(
    new URLSearchParams(search).get('return_to'),
    config,
  )
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  // One ask for the whole card: it holds for whichever way they sign in.
  const [remember, setRemember] = useState(false)
  const methods: Method[] = [
    ...(config.emailAndPassword.enabled ? ['password' as const] : []),
    ...(config.emailOtp ? ['code' as const] : []),
    ...(config.magicLink ? ['link' as const] : []),
  ]
  // The first it offers is the one shown; the others are a click away.
  const [method, setMethod] = useState<Method | undefined>(methods[0])
  const password = method === 'password'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const identifier = String(form.get('identifier') ?? '').trim()
    const password = String(form.get('password') ?? '')
    setBusy(true)
    setFailed(false)
    const { data, error } = config.username && !identifier.includes('@')
      ? await authClient.signIn.username({
        username: identifier,
        password,
        fetchOptions: { headers: rememberHeaders(remember) },
      })
      : await authClient.signIn.email({
        email: identifier,
        password,
        fetchOptions: { headers: rememberHeaders(remember) },
      })
    if (error) {
      setFailed(true)
      setBusy(false)
      return
    }
    // The app it returns to is a separate origin: a hard navigation.
    continueAfterSignIn(data, returnTo)
  }

  return (
    <Layout>
      <Card data-khatm-part='card'>
        <CardHeader data-khatm-part='header'>
          <CardTitle data-khatm-part='title'>{t('signIn.title')}</CardTitle>
          <CardDescription data-khatm-part='description'>
            {t('signIn.description')}
          </CardDescription>
        </CardHeader>
        <CardContent data-khatm-part='content' className='grid gap-4'>
          {failed && (
            <Alert data-khatm-part='alert' tone='destructive'>
              {t('signIn.failed')}
            </Alert>
          )}
          {config.passkey && canUsePasskeys() && (
            <PasskeySignIn returnTo={returnTo} remember={remember} />
          )}
          {password && (
            <form
              data-khatm-part='form'
              onSubmit={submit}
              className='grid gap-4'
            >
              <Field
                id='identifier'
                label={config.username
                  ? t('signIn.identifier')
                  : t('signIn.email')}
                type={config.username ? 'text' : 'email'}
                autoComplete={config.username ? 'username' : 'email'}
                required
              />
              <Field
                id='password'
                label={t('signIn.password')}
                type='password'
                autoComplete='current-password'
                required
              />
              <Button data-khatm-part='submit' type='submit' disabled={busy}>
                {busy ? t('signIn.submitting') : t('signIn.submit')}
              </Button>
            </form>
          )}
          {method === 'code' && (
            <SignInCode returnTo={returnTo} remember={remember} />
          )}
          {config.rememberDays !== undefined && (
            <Remember
              days={config.rememberDays}
              checked={remember}
              onChange={setRemember}
            />
          )}
          {method === 'link' && <SignInLink returnTo={returnTo} />}
          {methods.filter((other) => other !== method).map((other) => (
            <p
              key={other}
              data-khatm-part='switch'
              className='text-center text-sm'
            >
              <button
                type='button'
                className='underline underline-offset-4'
                onClick={() => setMethod(other)}
              >
                {t(SWITCH_TO[other])}
              </button>
            </p>
          ))}
          {config.socialProviders.length > 0 && (
            <>
              {methods.length > 0 && (
                <p className='text-center text-sm text-muted-foreground'>
                  {t('signIn.social')}
                </p>
              )}
              <SocialButtons
                providers={config.socialProviders}
                onSelect={(provider) =>
                  authClient.signIn.social({ provider, callbackURL: returnTo })}
              />
            </>
          )}
          {offersSignUp(config) && (
            <p data-khatm-part='switch' className='text-center text-sm'>
              {t('signIn.noAccount')}{' '}
              <a
                href={`/signup${search}`}
                className='underline underline-offset-4'
              >
                {t('signIn.toSignUp')}
              </a>
            </p>
          )}
        </CardContent>
      </Card>
    </Layout>
  )
}
