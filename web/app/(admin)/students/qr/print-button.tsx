'use client'

import { Printer } from 'lucide-react'

export function PrintButton() {
  return (
    <button onClick={() => window.print()} className="btn btn-primary print:hidden">
      <Printer size={17} aria-hidden /> Print
    </button>
  )
}
