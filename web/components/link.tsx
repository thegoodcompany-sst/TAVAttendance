'use client'

import NextLink, { useLinkStatus } from 'next/link'
import type { ComponentProps } from 'react'

function Pending() {
  const { pending } = useLinkStatus()
  return pending && (
    <span role="status" className="navigation-pending">
      <span className="sr-only">Loading page…</span>
    </span>
  )
}

export function Link({ children, ...props }: Omit<ComponentProps<typeof NextLink>, 'prefetch'>) {
  return (
    <NextLink {...props} prefetch={false}>
      {children}
      <Pending />
    </NextLink>
  )
}
