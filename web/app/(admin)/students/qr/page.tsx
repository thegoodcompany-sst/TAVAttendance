import { notFound } from 'next/navigation'
import QRCode from 'qrcode'
import { PageHeader } from '@/components/dashboard/page-header'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { getAllStudents } from '@/lib/queries/students'
import { StudentsBackLink } from '../back-link'
import { PrintButton } from './print-button'

export const metadata = { title: 'Student QR codes' }
export const dynamic = 'force-dynamic'

export default async function StudentQrPage() {
  if (!(await isFeatureEnabled('qr_sign_in'))) notFound()

  const students = await getAllStudents()

  // The kiosk reads the raw UUID. Keep names outside the QR payload.
  const codes = await Promise.all(students.map(async ({ id, fullName }) => ({
    id, fullName, svg: await QRCode.toString(id, { type: 'svg', margin: 4 }),
  })))

  return (
    <div className="page-stack print:space-y-0">
      <StudentsBackLink />
      <PageHeader
        className="print:hidden"
        title="Student QR codes"
        subtitle={`${codes.length} active student${codes.length === 1 ? '' : 's'}`}
      >
        {codes.length > 0 && <PrintButton />}
      </PageHeader>

      {codes.length === 0 ? (
        <p className="panel empty-state">No active students to print.</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-4 print:grid-cols-3 print:gap-0">
          {codes.map(({ id, fullName, svg }) => (
            <li
              key={id}
              className="panel flex break-inside-avoid flex-col items-center p-3 print:rounded-none print:border-dashed print:border-slate-500 print:p-1 print:shadow-none"
            >
              <div
                aria-hidden
                className="aspect-square w-full max-w-44 print:max-w-[42mm] [&>svg]:size-full"
                dangerouslySetInnerHTML={{ __html: svg }}
              />
              <p className="mb-1 text-center text-sm font-semibold wrap-anywhere print:text-black">{fullName}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
