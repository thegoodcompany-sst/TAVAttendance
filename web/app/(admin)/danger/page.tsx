import { notFound } from 'next/navigation'
import { TriangleAlert } from 'lucide-react'
import { createClient, getVerifiedUser } from '@/lib/supabase/server'
import { isSuperadmin } from '@/lib/superadmin'
import { PageHeader } from '@/components/dashboard/page-header'
import { WipeForm } from './wipe-form'

export const metadata = { title: 'Pre-launch data wipe' }

const WIPED = [
  'Students, enrolments and parent links',
  'All classes except Study Space',
  'All sessions, attendance and dismissals, including Study Space',
  'Results, result slips, student photos and awards',
  'Messages, food polls and responses',
  'Consent records, correction requests and the disclosure log',
  'App events and audit snapshots of deleted data',
]

const KEPT = [
  'Staff and parent accounts, logins and roles',
  'Feature flags and app settings',
  'Data Protection Notice versions',
  'The Study Space class itself',
]

export default async function DangerPage() {
  const supabase = await createClient()
  const { error: authError } = await getVerifiedUser(supabase)
  if (authError) throw authError
  if (!(await isSuperadmin(supabase))) notFound()

  return (
    <div className="page-stack max-w-4xl">
      <PageHeader
        title="Pre-launch data wipe"
        subtitle="Review which records and files will be deleted for the whole centre."
      />
      <div className="panel grid divide-y divide-border lg:grid-cols-[3fr_2fr] lg:divide-x lg:divide-y-0">
        <section className="panel-body">
          <h2 className="section-title text-destructive">Permanently deleted</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed marker:text-destructive">
            {WIPED.map(item => <li key={item}>{item}</li>)}
          </ul>
        </section>
        <section className="panel-body">
          <h2 className="section-title">Kept</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed marker:text-muted-foreground">
            {KEPT.map(item => <li key={item}>{item}</li>)}
          </ul>
        </section>
      </div>

      <section className="panel border-destructive/40">
        <header className="panel-head justify-start rounded-t-2xl border-destructive/20 bg-destructive/5 text-destructive">
          <TriangleAlert size={20} aria-hidden="true" />
          <h2 className="section-title text-destructive">This cannot be undone</h2>
        </header>
        <WipeForm />
      </section>
    </div>
  )
}
