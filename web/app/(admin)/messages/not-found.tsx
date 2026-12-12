import { Link } from '@/components/link'

export default function ThreadNotFound() {
  return (
    <div className="panel panel-body mx-auto max-w-3xl space-y-3">
      <h1 className="section-title">Conversation unavailable</h1>
      <p className="text-sm text-muted-foreground">
        Check that this parent is still linked to the student.
      </p>
      <Link href="/messages" className="btn btn-primary">All conversations</Link>
    </div>
  )
}
