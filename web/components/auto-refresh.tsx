'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import { RefreshCw, WifiOff } from 'lucide-react'

const interval = 30_000

export function AutoRefresh() {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [offline, setOffline] = useState(false)
  const last = useRef(0)

  function refresh() {
    last.current = Date.now()
    start(() => router.refresh())
  }

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (!last.current) last.current = Date.now()
    function schedule() {
      clearTimeout(timer)
      setOffline(!navigator.onLine)
      if (document.hidden || !navigator.onLine || pending) return
      const remaining = interval - (Date.now() - last.current)
      if (remaining <= 0) {
        last.current = Date.now()
        start(() => router.refresh())
      } else {
        timer = setTimeout(schedule, remaining)
      }
    }
    function reconnect() {
      last.current = 0
      schedule()
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    window.addEventListener('offline', schedule)
    window.addEventListener('online', reconnect)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', schedule)
      window.removeEventListener('offline', schedule)
      window.removeEventListener('online', reconnect)
    }
  }, [router, pending])

  return offline ? (
    <span role="status" className="inline-flex items-center gap-2 text-sm font-semibold text-amber-900">
      <WifiOff size={17} aria-hidden="true" /> Offline · Updates paused
    </span>
  ) : (
    <button
      type="button"
      onClick={refresh}
      disabled={pending}
      title="Refresh now. Checks for changes every 30 seconds."
      className="btn btn-secondary px-3"
    >
      <RefreshCw size={16} aria-hidden="true" className={pending ? 'animate-spin' : ''} />
      <span className="sr-only sm:not-sr-only">Refresh</span>
    </button>
  )
}
