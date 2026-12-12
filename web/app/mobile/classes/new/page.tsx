import { redirect } from 'next/navigation'
import { getMobileProfile } from '@/lib/mobile-queries'
import { PageHeader } from '@/components/dashboard/page-header'
import { MobileBackLink } from '@/components/mobile/back-link'
import { MobileClassForm } from '@/components/mobile/class-form'

export const metadata = { title: 'Add class' }

export default async function NewMobileClassPage() {
  const profile = await getMobileProfile()
  if (profile?.role !== 'admin') redirect('/mobile/classes')

  return (
    <>
      <MobileBackLink href="/mobile/classes">Classes</MobileBackLink>
      <div className="page-stack">
        <PageHeader title="Add class" />
        <MobileClassForm />
      </div>
    </>
  )
}
