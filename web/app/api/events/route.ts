import { type AppEvent, isAppEvent, MAX_EVENTS } from '@/lib/analytics-events'
import { isDemoRequest } from '@/lib/demo/state'
import { createClient, getVerifiedUser } from '@/lib/supabase/server'

const MAX_BYTES = 32 * 1024
const SESSION = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i

function sameOrigin(request: Request) {
  const { headers } = request
  const site = headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin') return false
  const target = new URL(request.url)
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return false
  const host = headers.get('host') ?? target.host
  // Next normalizes loopback IPs to localhost in request.url, but not Host.
  if (target.hostname === 'localhost' && /^(127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) {
    target.hostname = host.startsWith('[') ? '[::1]' : '127.0.0.1'
  }
  return host === target.host && headers.get('origin') === target.origin
}

type Batch = { owner: string; session: string; events: AppEvent[] }

async function readBatch(request: Request): Promise<Batch | null> {
  const length = request.headers.get('content-length')
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) return null
  const stream = request.body
  if (!stream) return null
  const reader = stream.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let body = ''
  let complete = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        complete = true
        break
      }
      bytes += value.byteLength
      if (bytes > MAX_BYTES) return null
      body += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
    if (!complete) await stream.cancel()
  }
  if (length !== null && bytes !== Number(length)) return null
  const batch = JSON.parse(body + decoder.decode())
  if (!batch || Object.keys(batch).length !== 3 || typeof batch.owner !== 'string' || !batch.owner
    || typeof batch.session !== 'string' || !SESSION.test(batch.session)
    || !Array.isArray(batch.events) || !batch.events.length || batch.events.length > MAX_EVENTS
    || !batch.events.every(isAppEvent)) return null
  return batch
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response(null, { status: 403 })
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return new Response(null, { status: 415 })
  }
  if (await isDemoRequest()) return new Response(null, { status: 204 })
  const batch = await readBatch(request).catch(() => null)
  if (!batch) return new Response(null, { status: 400 })

  try {
    const client = await createClient()
    const { data, error } = await getVerifiedUser(client)
    if (error || !data.user) return new Response(null, { status: 401 })
    if (data.user.id !== batch.owner) return new Response(null, { status: 403 })

    const events = batch.events.map(({ eventType, name, properties }) => ({
      event_type: eventType, name, properties, platform: 'web', session_id: batch.session,
      app_version: process.env.NEXT_PUBLIC_APP_VERSION ?? null,
    }))
    const result = await client.rpc('submit_app_events', { p_events: events })
    return new Response(null, { status: result.error ? 502 : 204 })
  } catch {
    return new Response(null, { status: 502 })
  }
}
