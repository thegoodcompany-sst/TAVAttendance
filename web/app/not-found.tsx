import { Link } from '@/components/link'
import { Brand } from '@/components/brand'

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center p-5">
      <section className="panel max-w-sm space-y-4 px-6 py-8 text-center">
        <Brand />
        <h1 className="text-2xl font-bold tracking-tight">Page unavailable</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          The link may be out of date, or this page may require a different account.
        </p>
        <Link href="/" className="btn btn-primary">Back to TAVA</Link>
      </section>
    </main>
  )
}
