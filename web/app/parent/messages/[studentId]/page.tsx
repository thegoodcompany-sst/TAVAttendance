import { Link } from '@/components/link'
import { notFound, redirect } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { getParentMessages } from '@/lib/parent-queries'
import { PageHeader } from '@/components/dashboard/page-header'
import { MessageComposer } from '@/components/message-composer'
import { MessageThread } from '@/components/message-thread'
import { sendParentMessage } from '@/app/actions/parent-portal'

export const metadata = { title: 'Messages with TAVA' }
export const dynamic = 'force-dynamic'

export default async function ParentMessagesPage({
  params,
}: {
  params: Promise<{ studentId: string }>
}) {
  if (!(await isFeatureEnabled('parent_portal'))) redirect('/parent')

  const { studentId } = await params
  const result = await getParentMessages(studentId)
  if (!result) notFound()

  return (
    <div className="page-stack">
      <div className="space-y-2">
        <Link href="/parent" className="text-link inline-flex min-h-11 items-center gap-2 text-sm">
          <ArrowLeft size={16} aria-hidden /> My children
        </Link>
        <PageHeader title="Messages with TAVA" subtitle={`About ${result.student.fullName}`} />
      </div>
      <MessageThread messages={result.messageRows} viewer="parent">
        <MessageComposer key={studentId} studentId={studentId} action={sendParentMessage} />
      </MessageThread>
    </div>
  )
}
