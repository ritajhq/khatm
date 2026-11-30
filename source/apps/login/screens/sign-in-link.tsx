import { Alert, Button } from '../components/ui/index.ts'
import { type FormEvent, useState } from 'react'
import { authClient } from '../lib/auth-client.ts'
import { usePage } from '../lib/context.tsx'
import { Field } from '../components/field.tsx'

const TOO_MANY_REQUESTS = 429

/**
 * Signing in with a link: the email, then a message that it was sent, whether or not the address can sign in here.
 * The link opens on the device the person follows it on, and brings them back to `returnTo`.
 */
export function SignInLink({ returnTo }: { returnTo: string }) {
  const { t } = usePage()
  const [sent, setSent] = useState(false)
  const [failed, setFailed] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const email = String(new FormData(event.currentTarget).get('email') ?? '')
      .trim()
    setBusy(true)
    setFailed(undefined)
    const { error } = await authClient.signIn.magicLink({
      email,
      callbackURL: returnTo,
    })
    setBusy(false)
    if (error) {
      setFailed(
        error.status === TOO_MANY_REQUESTS
          ? t('signIn.link.tooMany')
          : t('signIn.link.sendFailed'),
      )
      return
    }
    setSent(true)
  }

  return (
    <>
      {failed && (
        <Alert data-khatm-part='alert' tone='destructive'>{failed}</Alert>
      )}
      {sent
        ? (
          <>
            <Alert data-khatm-part='alert'>{t('signIn.link.sent')}</Alert>
            <p data-khatm-part='switch' className='text-center text-sm'>
              <button
                type='button'
                className='underline underline-offset-4'
                onClick={() => setSent(false)}
              >
                {t('signIn.link.change')}
              </button>
            </p>
          </>
        )
        : (
          <form data-khatm-part='form' onSubmit={send} className='grid gap-4'>
            <Field
              id='email'
              label={t('signIn.link.email')}
              type='email'
              autoComplete='email'
              required
            />
            <Button data-khatm-part='submit' type='submit' disabled={busy}>
              {busy ? t('signIn.link.sending') : t('signIn.link.send')}
            </Button>
          </form>
        )}
    </>
  )
}
