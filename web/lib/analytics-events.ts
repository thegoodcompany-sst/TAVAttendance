export const MAX_EVENTS = 100

export type AppEvent = {
  eventType: 'screen_view' | 'tap' | 'error' | 'crash' | 'ops'
  name: string
  properties: Record<string, string | number | boolean>
}

const screens = new Set([
  '/', '/overview', '/activity', '/analytics', '/awards', '/corrections', '/danger',
  '/feature-flags', '/health', '/messages', '/messages/{id}', '/result-slips', '/users',
  '/students', '/students/new', '/students/import', '/students/qr', '/students/{id}',
  '/privacy', '/api/export', '/other',
])

// Never capture arbitrary route segments, even for malformed IDs or new routes.
export function screenName(path: string) {
  if (screens.has(path)) return path
  if (path.startsWith('/students/')) return '/students/{id}'
  if (path.startsWith('/messages/')) return '/messages/{id}'
  return '/other'
}

export const errorNames = new Set(['Error', 'TypeError', 'SyntaxError', 'ReferenceError', 'RangeError', 'AbortError'])

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// Only these shapes may leave the browser or reach the authenticated RPC.
export function isAppEvent(value: unknown): value is AppEvent {
  if (!record(value) || Object.keys(value).length !== 3) return false
  const { eventType, name, properties: p } = value
  if (typeof name !== 'string' || !record(p)) return false
  const count = Object.keys(p).length
  switch (eventType) {
    case 'ops':
      return name === 'app_launch' && count === 1 && p.cold === true
    case 'screen_view':
      return screens.has(name) && count === 1 && typeof p.load_ms === 'number'
        && Number.isSafeInteger(p.load_ms) && p.load_ms >= 0
    case 'tap':
      return count === 1 && typeof p.path === 'string' && screens.has(p.path)
        && (name === 'a:result-slip-file' || /^button:type:(button|reset|submit)$/.test(name)
          || (name.startsWith('a:route:') && screens.has(name.slice('a:route:'.length))))
    case 'crash':
      return name === 'crash_detected' && count === 2 && p.mechanism === 'window.onerror'
        && typeof p.reason === 'string' && errorNames.has(p.reason)
    case 'error':
      return (name === 'unhandled_rejection' || name === 'admin_error_boundary') && count === 2
        && typeof p.message === 'string' && errorNames.has(p.message)
        && typeof p.screen === 'string' && screens.has(p.screen)
    default:
      return false
  }
}
