'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { type AppEvent, errorNames, isAppEvent, MAX_EVENTS, screenName } from './analytics-events'

type Enqueue = (event: AppEvent) => void

let activeEnqueue: Enqueue | null = null

declare global {
  interface Window {
    __tavaNavigationStart?: number
  }
}

export function redactAnalyticsText(value: unknown): string {
  return value instanceof Error && errorNames.has(value.name) ? value.name : 'Error'
}

export function trackAnalyticsEvent(event: AppEvent) {
  activeEnqueue?.(event)
}

export function AnalyticsCapture({ enabled, userId }: { enabled: boolean; userId: string }) {
  const pathname = usePathname()

  useEffect(() => {
    if (!enabled || !globalThis.crypto?.randomUUID) return

    const session = crypto.randomUUID()
    const queue: AppEvent[] = []
    const drain = () => {
      if (!queue.length) return
      const body = JSON.stringify({ owner: userId, session, events: queue })
      queue.length = 0
      void fetch('/api/events', {
        method: 'POST',
        mode: 'same-origin',
        redirect: 'error',
        referrerPolicy: 'origin',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body,
      }).catch(() => {})
    }

    const enqueue: Enqueue = ({ eventType, name, properties }) => {
      const event = { eventType, name, properties: { ...properties } }
      if (typeof properties.screen === 'string') event.properties.screen = screenName(properties.screen)
      if (!isAppEvent(event)) return
      queue.push(event)
      if (queue.length === MAX_EVENTS) drain()
    }

    activeEnqueue = enqueue
    enqueue({ eventType: 'ops', name: 'app_launch', properties: { cold: true } })

    const interval = window.setInterval(drain, 15_000)
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') drain()
    }
    const onClick = (event: MouseEvent) => {
      const element = event.target instanceof Element
        ? event.target.closest<HTMLElement>('button,a')
        : null
      if (!element) return

      let name
      if (element instanceof HTMLAnchorElement) {
        name = element.dataset.analytics === 'result-slip-file'
          ? 'a:result-slip-file'
          : `a:route:${screenName(element.pathname)}`
      } else if (element instanceof HTMLButtonElement) {
        name = `button:type:${element.type}`
      } else return
      enqueue({ eventType: 'tap', name, properties: { path: screenName(location.pathname) } })
    }
    const onError = (event: ErrorEvent) => {
      enqueue({
        eventType: 'crash',
        name: 'crash_detected',
        properties: { mechanism: 'window.onerror', reason: redactAnalyticsText(event.error ?? event.message) },
      })
    }
    const onRejection = (event: PromiseRejectionEvent) => {
      enqueue({
        eventType: 'error',
        name: 'unhandled_rejection',
        properties: { message: redactAnalyticsText(event.reason), screen: screenName(location.pathname) },
      })
    }

    document.addEventListener('visibilitychange', onVisibility)
    document.addEventListener('click', onClick)
    window.addEventListener('pagehide', drain)
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)

    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
      document.removeEventListener('click', onClick)
      window.removeEventListener('pagehide', drain)
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
      if (activeEnqueue === enqueue) activeEnqueue = null
      queue.length = 0
    }
  }, [enabled, userId])

  useEffect(() => {
    if (!enabled) return
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    const routeStart = window.__tavaNavigationStart
    const loadMs = routeStart == null
      ? navigation?.duration ?? performance.now()
      : performance.now() - routeStart
    window.__tavaNavigationStart = undefined
    trackAnalyticsEvent({
      eventType: 'screen_view',
      name: screenName(pathname),
      properties: { load_ms: Math.max(0, Math.round(loadMs)) },
    })
  }, [enabled, pathname, userId])

  return null
}
