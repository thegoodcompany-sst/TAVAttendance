import { Link } from '@/components/link'

export default function ParentNotFound() {
  return (
    <div className="panel panel-body space-y-3">
      <h1 className="section-title">This page is unavailable</h1>
      <p className="text-sm text-muted-foreground">
        Choose a child linked to your account or ask the centre for help.
      </p>
      <Link href="/parent" className="btn btn-primary">My children</Link>
    </div>
  )
}
