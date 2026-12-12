import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AnalyticsCapture, redactAnalyticsText, trackAnalyticsEvent } from './analytics'

const { cleanup } = vi.hoisted(() => ({ cleanup: [] as Array<() => void> }))
vi.mock('next/navigation', () => ({ usePathname: () => '/students/private-id' }))
vi.mock('react', () => ({
  useEffect: (effect: () => void | (() => void)) => {
    const dispose = effect()
    if (dispose) cleanup.push(dispose)
  },
}))

const send = vi.fn()
const interval = vi.fn()
const tap = () => trackAnalyticsEvent({ eventType: 'tap', name: 'button:type:submit', properties: { path: '/' } })
const batch = (index = 0) => JSON.parse(send.mock.calls[index][1].body)

beforeEach(() => {
  send.mockReset().mockResolvedValue(undefined)
  interval.mockReset()
  vi.stubGlobal('fetch', send)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval: interval, clearInterval: vi.fn() }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden' }))
})

afterEach(() => {
  cleanup.splice(0).forEach(dispose => dispose())
  vi.unstubAllGlobals()
})

it('skips collection entirely when disabled', () => {
  AnalyticsCapture({ enabled: false, userId: 'demo' })
  tap()
  window.dispatchEvent(new Event('pagehide'))
  expect(interval).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('sends each event once even when visibilitychange and pagehide both fire', () => {
  AnalyticsCapture({ enabled: true, userId: 'first' })
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('pagehide'))
  expect(send).toHaveBeenCalledExactlyOnceWith('/api/events', expect.objectContaining({
    method: 'POST', mode: 'same-origin', keepalive: true, referrerPolicy: 'origin', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
  }))
  expect(batch()).toMatchObject({
    owner: 'first', session: expect.any(String),
    events: [{ name: 'app_launch' }, { name: '/students/{id}' }],
  })
  tap()
  window.dispatchEvent(new Event('pagehide'))
  expect(batch(1).events).toMatchObject([{ eventType: 'tap' }])
})

it('drops failed batches, caps each at 100, and sends the remainder after 15 seconds', () => {
  send.mockRejectedValueOnce(new Error('offline'))
  AnalyticsCapture({ enabled: true, userId: 'first' })
  for (let i = 0; i < 99; i++) tap()
  expect(batch().events).toHaveLength(100)
  expect(interval).toHaveBeenCalledWith(expect.any(Function), 15_000)
  interval.mock.calls[0][0]()
  expect(batch(1).events).toHaveLength(1)
})

it('drops pending events and rotates the session on account change', () => {
  AnalyticsCapture({ enabled: true, userId: 'first' })
  window.dispatchEvent(new Event('pagehide'))
  tap()
  cleanup.splice(0).forEach(dispose => dispose())
  tap()
  AnalyticsCapture({ enabled: true, userId: 'second' })
  window.dispatchEvent(new Event('pagehide'))
  expect(send).toHaveBeenCalledTimes(2)
  expect(batch(1).owner).toBe('second')
  expect(batch(1).session).not.toBe(batch().session)
  expect(batch(1).events).toHaveLength(2)
})

it('sends only known labels, error categories and scrubbed routes', () => {
  AnalyticsCapture({ enabled: true, userId: 'first' })
  const error = Object.assign(new Error('private-message'), { name: 'private-name' })
  const properties = { path: '/users' }
  trackAnalyticsEvent({ eventType: 'tap', name: 'a:route:/', properties })
  properties.path = 'private-path'
  trackAnalyticsEvent({
    eventType: 'error', name: 'admin_error_boundary',
    properties: { screen: '/messages/private-id', message: redactAnalyticsText(error) },
  })
  trackAnalyticsEvent({ eventType: 'tap', name: 'private-label', properties: { path: '/' } })
  window.dispatchEvent(new Event('pagehide'))
  expect(batch().events.at(-2).properties).toEqual({ path: '/users' })
  expect(batch().events.at(-1).properties).toEqual({ screen: '/messages/{id}', message: 'Error' })
  expect(send.mock.calls[0][1].body).not.toContain('private')
})
