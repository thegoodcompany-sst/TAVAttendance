import Link from 'next/link'
import { Brand } from '@/components/brand'

export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh bg-white lg:grid-cols-[minmax(28rem,0.95fr)_minmax(0,1.05fr)]">
      <div className="mx-auto flex w-full max-w-[31rem] min-w-0 flex-col justify-between gap-10 px-6 py-7 sm:px-10 sm:py-10 lg:py-12">
        <Brand />
        <div className="min-w-0 py-4">{children}</div>
        <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>Talent Beacon Fellowship</span>
          <Link href="/privacy" prefetch={false} className="inline-flex min-h-10 items-center rounded-md underline-offset-4 hover:underline">
            Data Protection Notice
          </Link>
        </footer>
      </div>
      <div
        aria-hidden="true"
        className="arrival-art m-4 ml-0 hidden rounded-[1.75rem] bg-[#d0e9fa] bg-cover bg-[position:50%_58%] lg:block"
      />
    </main>
  )
}

export function AuthHeading({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <header className="mb-7 space-y-2">
      <h1 className="text-3xl leading-tight font-bold tracking-[-0.04em] sm:text-4xl">{title}</h1>
      <p className="text-[0.9375rem] leading-relaxed text-muted-foreground">{children}</p>
    </header>
  )
}
