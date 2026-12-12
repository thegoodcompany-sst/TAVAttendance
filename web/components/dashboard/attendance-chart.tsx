import { Link } from '@/components/link'
import { ArrowUpRight, ChevronDown } from 'lucide-react'
import { getDailyAttendance, type DailyAttendancePoint } from '@/lib/queries/analytics'

const dateLabel = new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' })

export function CheckInHistory({ days }: { days: DailyAttendancePoint[] }) {
  const peak = Math.max(0, ...days.map(day => day.present + day.late))
  if (!peak) return <p className="empty-state">No check-ins recorded on class days.</p>

  const step = Math.ceil(peak / 3)
  const dense = days.length > 4
  const labels = days.map(day => dateLabel.format(new Date(day.date)))

  return (
    <>
      <figure aria-hidden="true" className="relative mt-6 text-xs tabular-nums">
        <div className="absolute inset-x-0 top-0 flex h-36 flex-col justify-between text-muted-foreground">
          {[3, 2, 1, 0].map(i => (
            <div key={i} className="flex h-0 items-center gap-3">
              <span className="w-7 text-right">{step * i}</span>
              <div className="flex-1 border-t border-dashed" />
            </div>
          ))}
        </div>
        <div className="relative ml-10 flex h-36 items-end gap-1">
          {days.map(({ date, present, late }, index) => (
            <div key={date} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end"
              title={`${labels[index]}, ${present} on time, ${late} late`}>
              <div
                className="flex w-2/3 max-w-10 flex-col overflow-hidden rounded-t-md"
                style={{ height: `${(present + late) * 100 / (3 * step)}%` }}
              >
                <div className="bg-accent-marigold" style={{ flex: late }} />
                <div className="bg-brand" style={{ flex: present }} />
              </div>
            </div>
          ))}
        </div>
        <div className="mt-2 ml-10 flex justify-between gap-1 text-muted-foreground">
          {labels.map((label, i) => {
            if (dense && i !== 0 && i !== Math.floor(days.length / 2) && i !== days.length - 1) return null
            return <span key={days[i].date} className={dense ? '' : 'flex-1 text-center'}>{label}</span>
          })}
        </div>
        <figcaption className="mt-4 flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-2"><span className="size-2.5 rounded-[3px] bg-brand" />On time</span>
          <span className="inline-flex items-center gap-2"><span className="size-2.5 rounded-[3px] bg-accent-marigold" />Late</span>
        </figcaption>
      </figure>
      <details className="group mt-4 border-t">
        <summary className="text-link flex min-h-11 list-none items-center justify-between gap-2 rounded-md pt-2 text-sm [&::-webkit-details-marker]:hidden">
          Daily counts <ChevronDown className="group-open:rotate-180" size={17} aria-hidden="true" />
        </summary>
        <table className="w-full text-right text-sm tabular-nums">
          <caption className="sr-only">Check-ins by class day</caption>
          <thead className="text-xs text-muted-foreground">
            <tr><th scope="col" className="py-2 text-left">Date</th><th scope="col">On time</th><th scope="col">Late</th><th scope="col">Total</th></tr>
          </thead>
          <tbody className="divide-y">
            {days.map(({ date, present, late }, i) => (
              <tr key={date}>
                <th scope="row" className="py-2 text-left font-medium"><time dateTime={date}>{labels[i]}</time></th>
                <td>{present}</td><td>{late}</td><td className="font-semibold">{present + late}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  )
}

export async function RecentAttendance() {
  const days = await getDailyAttendance(14)
  return (
    <section className="panel panel-body" aria-labelledby="recent">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id="recent" className="section-title">Recent attendance</h2>
        <Link href="/analytics" className="text-link inline-flex min-h-10 items-center gap-1 rounded-md text-sm">
          Analytics <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
      </div>
      <p className="text-sm text-muted-foreground">Check-ins by class day · Last 14 days</p>
      <CheckInHistory days={days} />
    </section>
  )
}
