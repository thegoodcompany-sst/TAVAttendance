import { Link } from '@/components/link'
import { ArrowLeft } from 'lucide-react'

export function MobileBackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="text-link mb-2 inline-flex min-h-11 items-center gap-2 text-sm">
      <ArrowLeft size={18} className="shrink-0" aria-hidden="true" />
      {children}
    </Link>
  )
}
