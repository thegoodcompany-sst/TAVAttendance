const dateFormat = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

export function SessionDate({ date }: { date: string }) {
  return date ? <time dateTime={date} className="tabular-nums">{dateFormat.format(new Date(date))}</time> : null
}
