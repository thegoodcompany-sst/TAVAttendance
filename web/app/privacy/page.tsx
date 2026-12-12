import { Link } from '@/components/link'
import { ArrowLeft } from 'lucide-react'
import { Brand } from '@/components/brand'
import { getPrivacyNotice } from '@/lib/queries/pdpa'

export const metadata = { title: 'Data Protection Notice' }

export default async function PrivacyPage() {
  const notice = await getPrivacyNotice()
  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-4 pt-5 pb-14 sm:px-6 sm:pt-9">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <Brand />
        <Link href="/" className="btn btn-ghost">
          <ArrowLeft size={16} aria-hidden="true" /> Back to TAVA
        </Link>
      </header>
      <article className="panel p-5 sm:px-10 sm:py-9">
        <header className="mb-6 space-y-2 border-b pb-6">
          <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{notice?.title ?? 'Data Protection Notice'}</h1>
          {notice && <p className="text-sm text-muted-foreground">
            Version {notice.version} · <time dateTime={notice.publishedAt}>
              {new Date(notice.publishedAt).toLocaleDateString('en-SG', { dateStyle: 'long', timeZone: 'Asia/Singapore' })}
            </time>
          </p>}
        </header>
        {notice
          ? <div className="text-[0.975rem] leading-[1.8] wrap-anywhere whitespace-pre-wrap">{notice.body}</div>
          : <p className="text-muted-foreground">No data protection notice is available yet.</p>}
      </article>
    </main>
  )
}
