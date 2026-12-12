import { redirect } from 'next/navigation'
import { PageHeader } from '@/components/dashboard/page-header'
import { SignInBoard } from '@/components/mobile/sign-in-board'
import { todayInTz } from '@/lib/date'
import { getMobileProfile, getMobileSignInEntries } from '@/lib/mobile-queries'

export const metadata = { title: 'Student sign-in' }
export const dynamic = 'force-dynamic'

export default async function MobileSignInPage() {
  // The RPC checks admin access independently. A denied read must still send tutors back to their classes.
  const [profile, board] = await Promise.allSettled([getMobileProfile(), getMobileSignInEntries()])
  if (profile.status === 'rejected') throw profile.reason
  if (profile.value?.role !== 'admin') redirect('/mobile/classes')
  if (board.status === 'rejected') throw board.reason
  const today = todayInTz()
  const date = new Date(today).toLocaleDateString('en-SG', {
    timeZone: 'Asia/Singapore', weekday: 'long', day: 'numeric', month: 'long',
  })

  return (
    <div className="space-y-4">
      <PageHeader title="Student sign-in" subtitle={date} />
      <SignInBoard key={today} entries={board.value} />
    </div>
  )
}
