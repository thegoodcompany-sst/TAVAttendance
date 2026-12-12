import { InvalidInvite } from '@/components/auth/invite'
import { AuthShell } from '@/components/auth/shell'
import { isDemoRequest } from '@/lib/demo/state'
import { getVerifiedViewer } from '@/lib/queries/viewer'
import { SetPasswordForm } from './form'

export const metadata = { title: 'Set a password' }

async function InviteAccount() {
  if (await isDemoRequest()) return <InvalidInvite />
  const viewer = await getVerifiedViewer()
  if (!viewer) return <InvalidInvite />
  const { user, profile } = viewer
  return <SetPasswordForm userId={user.id} email={user.email} name={profile?.full_name} role={profile?.role} />
}

export default function SetPasswordPage() {
  return <AuthShell><InviteAccount /></AuthShell>
}
