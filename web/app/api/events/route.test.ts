import { beforeEach, expect, it, vi } from 'vitest'
import { POST } from './route'

const { demo, client, verify, rpc } = vi.hoisted(() => ({
  demo: vi.fn(), client: vi.fn(), verify: vi.fn(), rpc: vi.fn(),
}))
vi.mock('@/lib/demo/state', () => ({ isDemoRequest: demo }))
vi.mock('@/lib/supabase/server', () => ({ createClient: client, getVerifiedUser: verify }))

const origin = 'https://dashboard.example'
const event = { eventType: 'screen_view', name: '/students/{id}', properties: { load_ms: 10 } }
const batch = { owner: 'first', session: crypto.randomUUID(), events: [event] }
const json = JSON.stringify(batch)
function request(body: BodyInit = json, headers = {}, url = origin) {
  return new Request(url + '/api/events', {
    method: 'POST', body, headers: { origin, host: 'dashboard.example', 'content-type': 'application/json', ...headers },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  demo.mockResolvedValue(false)
  client.mockResolvedValue({ rpc })
  verify.mockResolvedValue({ data: { user: { id: 'first' } }, error: null })
  rpc.mockResolvedValue({ error: null })
})

it('sends only the validated web events with the verified user client', async () => {
  const req = request()
  expect((await POST(req)).status).toBe(204)
  expect(req.body?.locked).toBe(false)
  expect(verify).toHaveBeenCalledWith({ rpc })
  expect(rpc).toHaveBeenCalledExactlyOnceWith('submit_app_events', {
    p_events: [{
      event_type: event.eventType, name: event.name, properties: event.properties,
      session_id: batch.session, platform: 'web', app_version: process.env.NEXT_PUBLIC_APP_VERSION ?? null,
    }],
  })
})

it('matches loopback requests despite Next normalizing IPs to localhost', async () => {
  const headers = { origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000' }
  expect((await POST(request(json, headers, 'http://localhost:3000'))).status).toBe(204)
  expect(rpc).toHaveBeenCalledOnce()
})

it('requires Origin even when Fetch Metadata indicates same-origin', async () => {
  const req = request(json, { 'sec-fetch-site': 'same-origin' })
  req.headers.delete('origin')
  expect((await POST(req)).status).toBe(403)
  expect(client).not.toHaveBeenCalled()
})

it.each([
  { origin: 'null' }, { origin: origin + '.invalid' }, { origin: 'http://dashboard.example' },
  { origin: origin + ':3000' }, { origin: origin + '/' }, { host: 'wrong.example' },
  { 'sec-fetch-site': 'same-site' }, { 'content-type': 'text/plain' },
])('rejects cross-origin and non-JSON requests before auth (%o)', async headers => {
  expect((await POST(request(json, headers))).status).toBeGreaterThanOrEqual(400)
  expect(client).not.toHaveBeenCalled()
})

it('skips demo and rejects unauthenticated or mismatched actors', async () => {
  demo.mockResolvedValueOnce(true)
  expect((await POST(request())).status).toBe(204)
  expect(client).not.toHaveBeenCalled()
  verify.mockResolvedValueOnce({ data: { user: null }, error: null })
  expect((await POST(request())).status).toBe(401)
  verify.mockResolvedValueOnce({ data: { user: { id: 'first' } }, error: new Error('revoked') })
  expect((await POST(request())).status).toBe(401)
  expect((await POST(request(JSON.stringify({ ...batch, owner: 'second' })))).status).toBe(403)
  expect(rpc).not.toHaveBeenCalled()
})

it('rejects malformed, empty, oversized and personal payloads before auth', async () => {
  for (const events of [
    [], [null], Array(101).fill(event), [{ ...event, name: '/students/private-id' }],
    [{ ...event, properties: { load_ms: 1, label: 'private' } }], [{ ...event, user_id: 'other' }],
  ]) {
    expect((await POST(request(JSON.stringify({ ...batch, events })))).status).toBe(400)
  }
  expect((await POST(request('bad JSON'))).status).toBe(400)
  expect((await POST(request(json.replace(batch.session, 'private')))).status).toBe(400)
  expect((await POST(request(json, { 'content-length': '32769' }))).status).toBe(400)
  const invalid = new TextEncoder().encode(json)
  invalid[json.indexOf('first')] = 0xff
  expect((await POST(request(invalid))).status).toBe(400)
  expect(client).not.toHaveBeenCalled()
})

it('bounds the actual streamed bytes even without Content-Length', async () => {
  const body = new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder()
      controller.enqueue(bytes.encode(' '.repeat(32000)))
      controller.enqueue(bytes.encode(' '.repeat(768) + json))
      controller.close()
    },
  })
  const req = new Request(origin + '/api/events', {
    method: 'POST', headers: request().headers, body, duplex: 'half',
  } as RequestInit)
  expect((await POST(req)).status).toBe(400)
  expect(body.locked).toBe(false)
  expect(client).not.toHaveBeenCalled()
})

it('discards unread chunks after a decoding failure and releases the stream', async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(0xff))
      controller.enqueue(new TextEncoder().encode(json))
      controller.close()
    },
  })
  const req = new Request(origin + '/api/events', {
    method: 'POST', headers: request().headers, body, duplex: 'half',
  } as RequestInit)
  expect((await POST(req)).status).toBe(400)
  expect(body.locked).toBe(false)
  const reader = body.getReader()
  expect((await reader.read()).done).toBe(true)
  reader.releaseLock()
})

it('does not expose RPC errors to callers', async () => {
  rpc.mockResolvedValueOnce({ error: { message: 'private' } }).mockRejectedValueOnce(new Error('private'))
  for (let i = 0; i < 2; i++) {
    const result = await POST(request())
    expect(result.status).toBe(502)
    expect(await result.text()).toBe('')
  }
})
