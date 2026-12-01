import { Alert, Button } from '../components/ui/index.ts'
import { type FormEvent, useEffect, useState } from 'react'
import {
  authClient,
  canUsePasskeys,
  continueAfterSignIn,
  rememberHeaders,
} from '../lib/auth-client.ts'
import {
  DeclinedOffer,
  PasskeyOffer,
} from '../components/passkey-offer.tsx'
import { usePage } from '../lib/context.tsx'
import { Field } from '../components/field.tsx'

/** Seconds before a new code may be asked for. */
const RESEND_AFTER_SECONDS = 30
const TOO_MANY_REQUESTS = 429

type Step =
  | { name: 'email' }
  | { name: 'code'; email: string }
  | { name: 'offer' }

/**
 * Signing in with a one-time code: the email first, then the code that was
 * sent to it. The first step answers the same for an address that can't sign
 * in here, so it never says whether one can.
 */
export function SignInCode(
  { returnTo, remember }: { returnTo: string; remember: boolean },
) {
  const { t, config } = usePage()
  const [step, setStep] = useState<Step>({ name: 'email' })
  const [failed, setFailed] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [waitSeconds, setWaitSeconds] = useState(0)

  useEffect(() => {
    if (waitSeconds <= 0) return
    const timer = setTimeout(() => setWaitSeconds(waitSeconds - 1), 1000)
    return () => clearTimeout(timer)
  }, [waitSeconds])

  async function sendCode(email: string): Promise<boolean> {
    setBusy(true)
    setFailed(undefined)
    const { error } = await authClient.emailOtp.sendVerificationOtp({
      email,
      type: 'sign-in',
    })
    setBusy(false)
    if (error) {
      setFailed(
        error.status === TOO_MANY_REQUESTS
          ? t('signIn.code.tooMany')
          : t('signIn.code.sendFailed'),
      )
      return false
    }
    setWaitSeconds(RESEND_AFTER_SECONDS)
    return true
  }

  async function askForCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const email = String(new FormData(event.currentTarget).get('email') ?? '')
      .trim()
    if (await sendCode(email)) setStep({ name: 'code', email })
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (step.name !== 'code') return
    const otp = String(new FormData(event.currentTarget).get('otp') ?? '')
      .trim()
    setBusy(true)
    setFailed(undefined)
    const { data, error } = await authClient.signIn.emailOtp({
      email: step.email,
      otp,
      fetchOptions: { headers: rememberHeaders(remember) },
    })
    if (error) {
      setFailed(
        error.status === TOO_MANY_REQUESTS
          ? t('signIn.code.tooMany')
          : t('signIn.code.failed'),
      )
      setBusy(false)
      return
    }
    // Signed in by a code: the moment to offer the device instead, unless an
    // OAuth app is already being sent back to, or this device said not now.
    const redirecting = (data as { redirect?: unknown } | null)?.redirect === true
    if (config.passkey && canUsePasskeys() && !redirecting && !DeclinedOffer.given()) {
      setBusy(false)
      setStep({ name: 'offer' })
      return
    }
    // The app it returns to is a separate origin: a hard navigation.
    continueAfterSignIn(data, returnTo)
  }

  return (
    <>
      {failed && (
        <Alert data-khatm-part='alert' tone='destructive'>{failed}</Alert>
      )}
      {step.name === 'offer' && (
        <PasskeyOffer onDone={() => continueAfterSignIn(null, returnTo)} />
      )}
      {step.name === 'email' && (
        <form
          data-khatm-part='form'
          onSubmit={askForCode}
          className='grid gap-4'
        >
          <Field
            id='email'
            label={t('signIn.code.email')}
            type='email'
            autoComplete='email'
            required
          />
          <Button data-khatm-part='submit' type='submit' disabled={busy}>
            {busy ? t('signIn.code.sending') : t('signIn.code.send')}
          </Button>
        </form>
      )}
      {step.name === 'code' && (
        <form data-khatm-part='form' onSubmit={signIn} className='grid gap-4'>
          <Alert data-khatm-part='alert'>{t('signIn.code.sent')}</Alert>
          <Field
            id='otp'
            label={t('signIn.code.label')}
            inputMode='numeric'
            autoComplete='one-time-code'
            pattern='[0-9]{4,10}'
            required
          />
          <Button data-khatm-part='submit' type='submit' disabled={busy}>
            {busy ? t('signIn.code.verifying') : t('signIn.code.submit')}
          </Button>
          <p
            data-khatm-part='switch'
            className='grid gap-2 text-center text-sm'
          >
            <button
              type='button'
              className='underline underline-offset-4 disabled:no-underline disabled:opacity-60'
              disabled={busy || waitSeconds > 0}
              onClick={() =>
                sendCode(step.email)}
            >
              {t('signIn.code.resend')}
              {waitSeconds > 0 ? ` (${waitSeconds})` : ''}
            </button>
            <button
              type='button'
              className='underline underline-offset-4'
              onClick={() => {
                setFailed(undefined)
                setStep({ name: 'email' })
              }}
            >
              {t('signIn.code.change')}
            </button>
          </p>
        </form>
      )}
    </>
  )
}
