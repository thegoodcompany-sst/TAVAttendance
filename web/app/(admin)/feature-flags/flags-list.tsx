'use client'

import { useId } from 'react'
import { Switch } from '@/components/ui/switch'
import { setFeatureFlag } from '@/app/actions/feature-flags'
import type { FeatureFlagKey } from '@/lib/feature-flags'
import type { FlagRow } from '@/lib/queries/users'
import { useActionFeedback } from '@/components/use-action-feedback'

const titles: Record<FeatureFlagKey, string> = {
  parent_portal: 'Parent portal',
  push_notifications: 'Push notifications for parents',
  student_photos: 'Student photos',
  study_space_tracking: 'Study Space tracking',
  test_mode: 'Test mode',
  session_notes: 'Tutor session notes',
  qr_sign_in: 'QR code sign-in at the kiosk',
  awards: 'Attendance and punctuality awards',
  analytics: 'App usage analytics',
  retrospective_sessions: 'Create and correct past sessions',
  nfc_sign_in: 'NFC card sign-in at the arrival station',
}

const updated = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric',
})

export function FlagsList({ flags }: { flags: FlagRow[] }) {
  return (
    <ul className="divide-y divide-border">
      {flags.map(flag => <FlagItem key={flag.key} flag={flag} />)}
    </ul>
  )
}

function FlagItem({ flag }: { flag: FlagRow }) {
  const { pending, error, run } = useActionFeedback(
    'Could not confirm this change. Reload to check the current setting before trying again.',
  )
  const id = useId()
  const title = Object.hasOwn(titles, flag.key) ? titles[flag.key as FeatureFlagKey] : flag.key
  const description = flag.description?.trim()
  const details = [description && `${id}-description`, error && `${id}-error`].filter(Boolean).join(' ')

  return (
    <li className="panel-body grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm [overflow-wrap:anywhere]">
      <h3 className="text-base font-bold text-brand-ink">{title}</h3>
      <div className="flex min-h-11 items-center gap-2.5 sm:row-span-2 sm:self-start">
        <span role="status" className={flag.enabled ? 'font-semibold text-brand' : 'text-muted-foreground'}>
          <span className="sr-only">{title} </span>
          {pending ? 'Saving…' : flag.enabled ? 'On' : 'Off'}
        </span>
        <Switch
          checked={flag.enabled}
          onCheckedChange={next => run(() => setFeatureFlag(flag.key, next))}
          disabled={pending}
          aria-label={title}
          aria-describedby={details || undefined}
        />
      </div>
      <div className="col-span-full space-y-2 sm:col-span-1">
        {description && <p id={`${id}-description`} className="max-w-prose leading-relaxed">{description}</p>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <code className="rounded bg-muted px-1.5 py-1">{flag.key}</code>
          <span>Updated <time dateTime={flag.updated_at}>{updated.format(new Date(flag.updated_at))}</time></span>
        </div>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="notice notice-error col-span-full">
          <span className="sr-only">{title}. </span>{error}
        </p>
      )}
    </li>
  )
}
