import { Invite } from '@/components/auth/invite'
import { AuthShell } from '@/components/auth/shell'

export const metadata = { title: 'Check your link' }

export default function ConfirmPage() {
  return <AuthShell><Invite /></AuthShell>
}
