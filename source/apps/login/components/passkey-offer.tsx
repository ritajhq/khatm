import { useState } from 'react'
import { Alert, Button } from './ui/index.ts'
import { authClient } from '../lib/auth-client.ts'
import { usePage } from '../lib/context.tsx'

/** Where a device remembers that its person said "not now", so they are not asked after every sign-in. */
const DECLINED_KEY = 'khatm.passkey.offer.declined'

/**
 * After a sign-in by code, offers to sign in with this device next time. Saying
 * "not now" is remembered on the device; either way the person goes on.
 */
export function PasskeyOffer({ onDone }: { onDone: () => void }) {
  const { t } = usePage()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function add() {
    setBusy(true)
    setFailed(false)
    const result = await authClient.passkey.addPasskey()
    setBusy(false)
    if (result?.error) {
      setFailed(true)
      return
    }
    onDone()
  }

  function skip() {
    DeclinedOffer.remember()
    onDone()
  }

  return (
    <div data-khatm-part='passkey-offer' className='grid gap-4'>
      <p className='text-base font-medium'>{t('passkey.offer.title')}</p>
      <p className='text-sm text-muted-foreground'>
        {t('passkey.offer.description')}
      </p>
      {failed && (
        <Alert data-khatm-part='alert' tone='destructive'>
          {t('passkey.offer.failed')}
        </Alert>
      )}
      <Button data-khatm-part='submit' type='button' disabled={busy} onClick={add}>
        {busy ? t('passkey.offer.adding') : t('passkey.offer.add')}
      </Button>
      <button
        type='button'
        data-khatm-part='switch'
        className='text-center text-sm underline underline-offset-4'
        onClick={skip}
      >
        {t('passkey.offer.skip')}
      </button>
    </div>
  )
}

/** This device's memory of its person saying "not now" to a passkey. */
export class DeclinedOffer {
  static given(): boolean {
    try {
      return globalThis.localStorage?.getItem(DECLINED_KEY) === 'true'
    } catch {
      return false
    }
  }

  static remember(): void {
    try {
      globalThis.localStorage?.setItem(DECLINED_KEY, 'true')
    } catch {
      // No storage: they will be asked again, which is all it costs.
    }
  }
}
