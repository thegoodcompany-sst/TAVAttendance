const centreDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore' })
const registerDate = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
})

export function formatRegisterDate(date: string) {
  return registerDate.format(new Date(date))
}

export function todayInTz(tz = 'Asia/Singapore'): string {
  const formatter = tz === 'Asia/Singapore' ? centreDate : new Intl.DateTimeFormat('en-CA', { timeZone: tz })
  return formatter.format(new Date())
}

export function isBirthDate(value: string, today: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') || value > today) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function addDays(date: string, offsetDays: number): string {
  const base = new Date(`${date}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + offsetDays)
  return base.toISOString().slice(0, 10)
}

/**
 * Whether a YYYY-MM-DD calendar date falls on a TAVA tuition day (Mon or Thu).
 * Parsed as UTC midnight so the weekday matches the calendar date exactly.
 */
export function isTuitionDay(date: string): boolean {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay()
  return dow === 1 || dow === 4
}

/** Monday of the ISO week containing a YYYY-MM-DD date, as YYYY-MM-DD. */
export function weekStartOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}

export function formatScheduleTime(raw: string): string {
  const parts = raw.split(':')
  const h = parseInt(parts[0], 10)
  const m = parts[1]
  const ampm = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 || 12
  return `${h12}:${m} ${ampm}`
}
