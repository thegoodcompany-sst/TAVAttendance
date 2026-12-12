import { UserPlus } from 'lucide-react'
import { PageHeader } from '@/components/dashboard/page-header'
import { getAllStudents } from '@/lib/queries/students'
import { getParentStudentLinks, getTeamMembers } from '@/lib/queries/users'
import { createClient, getVerifiedUser } from '@/lib/supabase/server'
import { isSuperadmin } from '@/lib/superadmin'
import { InviteForm } from './invite-form'
import { ManageChildren } from './manage-children'
import { RemoveUserButton } from './remove-button'

export const metadata = { title: 'Users' }

const ROLE_BADGE: Record<string, { label: string; className: string }> = {
  admin: { label: 'Admin', className: 'bg-brand-soft text-brand' },
  tutor: { label: 'Tutor', className: 'bg-emerald-50 text-emerald-800' },
  parent: { label: 'Parent', className: 'bg-muted text-brand-ink' },
  arrival_station: { label: 'Arrival station', className: 'bg-amber-50 text-amber-900' },
}

const joinedDate = new Intl.DateTimeFormat('en-SG', {
  timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric',
})

export default async function UsersPage() {
  const supabase = await createClient()
  const [members, students, links, superadmin, auth] = await Promise.all([
    getTeamMembers(),
    getAllStudents(),
    getParentStudentLinks(),
    isSuperadmin(supabase),
    getVerifiedUser(supabase),
  ])
  if (auth.error) throw auth.error

  const roster = students.map(({ id, fullName }) => ({ id, fullName }))
  const studentNames = new Map(roster.map(s => [s.id, s.fullName]))
  const childrenByParent = new Map<string, string[]>()
  for (const { parent_id, student_id } of links) {
    if (!studentNames.has(student_id)) continue
    const children = childrenByParent.get(parent_id) ?? []
    children.push(student_id)
    childrenByParent.set(parent_id, children)
  }

  return (
    <div className="page-stack">
      <PageHeader title="Users" subtitle="Manage accounts and choose which students each parent can see.">
        <a href="#invite" className="btn btn-primary lg:hidden">
          <UserPlus size={17} aria-hidden="true" /> Invite user
        </a>
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_23rem]">
        <section className="panel">
          <header className="panel-head">
            <h2 className="section-title">Accounts</h2>
            <span className="text-sm tabular-nums text-muted-foreground">{members.length} total</span>
          </header>
          {members.length === 0 ? (
            <p className="empty-state">No accounts yet. Send an invite to get started.</p>
          ) : (
            <ul className="divide-y divide-border">
              {members.map(member => {
                const badge = ROLE_BADGE[member.role]
                const self = member.id === auth.data.user?.id
                const name = member.full_name?.trim() || 'Unnamed account'
                const linkedStudentIds = childrenByParent.get(member.id) ?? []
                return (
                  <li key={member.id} className="panel-body space-y-2 text-sm [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <div className="min-w-0 flex-[1_1_12rem]">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <h3 className="font-bold text-brand-ink">{name}{self && ' (you)'}</h3>
                          <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${badge?.className ?? 'bg-muted'}`}>
                            {badge?.label ?? member.role}
                          </span>
                        </div>
                        <p className="mt-1 text-muted-foreground">
                          Joined <time dateTime={member.created_at}>{joinedDate.format(new Date(member.created_at))}</time>
                        </p>
                      </div>
                      {!self && (superadmin || member.role !== 'admin') && (
                        <RemoveUserButton userId={member.id} name={name} />
                      )}
                    </div>
                    {member.role === 'parent' && (
                      <div className="rounded-xl bg-muted/60 px-3 py-1">
                        <div className="pt-2">
                          {linkedStudentIds.length
                            ? linkedStudentIds.map(id => studentNames.get(id)).sort().join(', ')
                            : 'No active students linked'}
                        </div>
                        <ManageChildren
                          parentId={member.id}
                          parentName={name}
                          students={roster}
                          linkedStudentIds={linkedStudentIds}
                        />
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section id="invite" tabIndex={-1} className="panel scroll-mt-20">
          <header className="panel-head">
            <h2 className="section-title">Invite user</h2>
          </header>
          <InviteForm canInviteAdmin={superadmin} />
        </section>
      </div>
    </div>
  )
}
