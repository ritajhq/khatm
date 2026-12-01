import { usePage } from '../lib/context.tsx'

/**
 * Whether to keep the person signed in on this device. Unticked unless they
 * tick it: on a shared or borrowed device the short session is the safe one.
 */
export function Remember(
  { days, checked, onChange }: {
    days: number
    checked: boolean
    onChange: (checked: boolean) => void
  },
) {
  const { t } = usePage()
  return (
    <label
      data-khatm-part='remember'
      className='flex items-center gap-2 text-sm'
    >
      <input
        type='checkbox'
        name='remember'
        className='size-4'
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      {t('signIn.remember').replace('{days}', String(days))}
    </label>
  )
}
