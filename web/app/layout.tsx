import type { Metadata } from 'next'
import { DM_Sans } from 'next/font/google'
import './globals.css'

const dmSans = DM_Sans({
  variable: '--font-dm-sans',
  subsets: ['latin'],
  display: 'swap',
  preload: false,
})

export const metadata: Metadata = {
  title: { default: 'TAVA Attendance', template: '%s · TAVA Attendance' },
  description: 'Attendance, class registers and family updates for the TAVA tuition centre.',
  robots: { index: false, follow: false },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-SG" className={dmSans.variable}>
      <body>{children}</body>
    </html>
  )
}
