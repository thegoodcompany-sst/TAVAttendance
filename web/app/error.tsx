'use client'

import { PageError } from '@/components/page-error'

export default function RootError(props: React.ComponentProps<typeof PageError>) {
  return <main className="grid min-h-dvh place-items-center p-5"><PageError {...props} /></main>
}
