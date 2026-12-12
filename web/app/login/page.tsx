import { Invite } from '@/components/auth/invite'
import { AuthShell, AuthHeading } from '@/components/auth/shell'
import { LoginForm } from './form'

export const metadata = { title: 'Sign in' }

export default function LoginPage() {
  return (
    <AuthShell>
      <Invite>
        <AuthHeading title="Welcome back">
          Sign in with your staff or parent account.
        </AuthHeading>
        <LoginForm />
      </Invite>
    </AuthShell>
  )
}
