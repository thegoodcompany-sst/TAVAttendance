import { Link } from '@/components/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { PageHeader } from '@/components/dashboard/page-header'
import { MessageComposer } from '@/components/message-composer'
import { MessageThread } from '@/components/message-thread'
import { replyToThread } from '@/app/actions/messages'
import { getAdminThread } from '@/lib/queries/messages'
import { MarkThreadRead } from './mark-thread-read'

export const metadata = { title: 'Family conversation' }
export const dynamic = 'force-dynamic'

export default async function AdminThreadPage({
  params,
  searchParams,
}: {
  params: Promise<{ studentId: string }>
  searchParams: Promise<{ parentId?: string | string[] }>
}) {
  const [{ studentId }, query] = await Promise.all([params, searchParams])
  if (typeof query.parentId !== 'string') notFound()
  const parentId = query.parentId.toLowerCase()
  const thread = await getAdminThread(studentId, parentId)
  if (!thread) notFound()

  return (
    <div className="page-stack max-w-3xl">
      <div className="space-y-2">
        <Link href="/messages" className="text-link inline-flex min-h-11 items-center gap-2 text-sm">
          <ArrowLeft size={16} aria-hidden /> All conversations
        </Link>
        <PageHeader title={thread.parentName} subtitle={`About ${thread.studentName}`} />
      </div>
      {thread.hasUnread && <MarkThreadRead key={`${studentId}:${parentId}`} studentId={studentId} parentId={parentId} />}
      <MessageThread messages={thread.messages} viewer="centre" parentName={thread.parentName}>
        <MessageComposer key={`${studentId}:${parentId}`} studentId={studentId} recipientId={parentId} action={replyToThread} />
      </MessageThread>
    </div>
  )
}
