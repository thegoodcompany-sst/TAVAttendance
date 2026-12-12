'use client'

import { useActionFeedback } from '@/components/use-action-feedback'
import { useRouter } from 'next/navigation'
import { saveClass } from '@/app/actions/mobile'
import type { MobileClass } from '@/lib/mobile-queries'

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const durations = [30, 45, 60, 75, 90, 105, 120, 150, 180, 210, 240]

export function MobileClassForm({ initial }: { initial?: MobileClass }) {
  const router = useRouter()
  const { pending: isPending, error, run } = useActionFeedback(
    'We couldn’t confirm the save. Check the class list before trying again.',
  )
  const duration = initial?.durationMinutes ?? 90

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    run(async () => {
      const result = await saveClass({
        id: initial?.id,
        name: String(form.get('name')),
        subject: String(form.get('subject')),
        level: String(form.get('level')),
        scheduleDay: String(form.get('scheduleDay')),
        scheduleTime: String(form.get('scheduleTime')),
        durationMinutes: Number(form.get('durationMinutes')),
      })
      if (result.error) return result
      router.push(`/mobile/classes/${result.classId}`)
      return result
    })
  }

  return (
    <form onSubmit={submit} className="panel panel-body space-y-5">
      <fieldset disabled={isPending} className="grid min-w-0 gap-4 min-[420px]:grid-cols-2">
        <label className="col-span-full">
          <span className="field-label">Class name</span>
          <input className="field" name="name" required defaultValue={initial?.name} placeholder="Sec 2 Math" />
        </label>
        <label>
          <span className="field-label">Subject</span>
          <select className="field" name="subject" defaultValue={initial?.subject ?? ''}>
            <option value="">No subject</option>
            <option>Math</option>
            <option>English</option>
            {initial?.subject && !['Math', 'English'].includes(initial.subject) && <option>{initial.subject}</option>}
          </select>
        </label>
        <label>
          <span className="field-label">Level</span>
          <input className="field" name="level" defaultValue={initial?.level ?? ''} placeholder="Sec 2" />
        </label>
      </fieldset>
      <fieldset disabled={isPending} className="grid min-w-0 gap-4 border-t pt-4 min-[420px]:grid-cols-2 sm:grid-cols-3">
        <label>
          <span className="field-label">Day</span>
          <select className="field" name="scheduleDay" defaultValue={initial?.scheduleDay ?? ''}>
            <option value="">Flexible</option>
            {weekdays.map(day => <option key={day}>{day}</option>)}
          </select>
        </label>
        <label className="min-w-0">
          <span className="field-label">Start time</span>
          <input type="time" className="field min-w-0" name="scheduleTime" defaultValue={initial?.scheduleTime?.slice(0, 5)} />
        </label>
        <label>
          <span className="field-label">Duration</span>
          <select className="field" name="durationMinutes" defaultValue={duration}>
            {!durations.includes(duration) && <option value={duration}>{duration} minutes</option>}
            {durations.map(value => <option key={value} value={value}>{value} minutes</option>)}
          </select>
        </label>
      </fieldset>
      {error && <p role="alert" className="notice notice-error">{error}</p>}
      <button disabled={isPending} className="btn btn-primary w-full">
        {isPending ? 'Saving…' : initial ? 'Save class' : 'Add class'}
      </button>
    </form>
  )
}
