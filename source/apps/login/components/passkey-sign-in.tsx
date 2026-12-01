import { useState } from 'react'
import { Alert, Button } from './ui/index.ts'
import {
  authClient,
  continueAfterSignIn,
  rememberHeaders,
} from '../lib/auth-client.ts'
import { usePage } from '../lib/context.tsx'

/** Signing in with a passkey this device holds: one touch, nothing typed. */
export function PasskeySignIn(
  { returnTo, remember }: { returnTo: string; remember: boolean },
) {
  const { t } = usePage()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function signIn() {
    setBusy(true)
    setFailed(false)
    const result = await authClient.signIn.passkey({
      fetchOptions: { headers: rememberHeaders(remember) },
    })
    if (result?.error) {
      setFailed(true)
      setBusy(false)
      return
    }
    continueAfterSignIn(result?.data, returnTo)
  }

  return (
    <div data-khatm-part='passkey' className='grid gap-3'>
      {failed && (
        <Alert data-khatm-part='alert' tone='destructive'>
          {t('signIn.passkey.failed')}
        </Alert>
      )}
      <Button data-khatm-part='submit' type='button' disabled={busy} onClick={signIn}>
        {busy ? t('signIn.passkey.working') : t('signIn.passkey.use')}
      </Button>
    </div>
  )
}
