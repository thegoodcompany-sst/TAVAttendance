import { Link } from '@/components/link'
import { ArrowLeft } from 'lucide-react'

export function StudentsBackLink() {
  return (
    <Link href="/students" className="text-link inline-flex min-h-11 items-center gap-2 text-sm print:hidden">
      <ArrowLeft size={16} aria-hidden /> All students
    </Link>
  )
}
