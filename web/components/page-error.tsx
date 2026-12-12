'use client'

import { useEffect, useTransition } from 'react'
import { RefreshCw } from 'lucide-react'
import { redactAnalyticsText, trackAnalyticsEvent } from '@/lib/analytics'

export function PageError({ error, retry }: { error: Error; retry: () => void }) {
  const [pending, start] = useTransition()

  useEffect(() => {
    const path = location.pathname
    const area = path.startsWith('/parent') ? 'parent' : path.startsWith('/mobile') ? 'mobile' : 'admin'
    trackAnalyticsEvent({
      eventType: 'error',
      name: `${area}_error_boundary`,
      properties: { message: redactAnalyticsText(error), screen: area === 'parent' ? '/parent' : path },
    })
  }, [error])

  return (
    <section className="panel mx-auto my-10 max-w-md space-y-4 px-5 py-8 text-center" role="alert">
      <h1 className="text-xl font-bold tracking-tight">We couldn’t load this page</h1>
      <p className="text-sm leading-relaxed text-muted-foreground">
        Check your connection and try again. If the problem continues, contact the centre.
      </p>
      <button type="button" className="btn btn-primary" disabled={pending} onClick={() => start(retry)}>
        <RefreshCw size={16} aria-hidden="true" className={pending ? 'animate-spin' : ''} />
        {pending ? 'Retrying…' : 'Try again'}
      </button>
    </section>
  )
}
