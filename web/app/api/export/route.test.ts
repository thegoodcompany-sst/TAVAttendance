import JSZip from 'jszip'
import { beforeEach, expect, it, vi } from 'vitest'
import { createDemoClient } from '@/lib/demo/emulator'
import { GET } from './route'

const { client, getUser, rpc } = vi.hoisted(() => ({
  client: vi.fn(), getUser: vi.fn(), rpc: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createClient: client }))

beforeEach(() => {
  vi.resetAllMocks()
  const { from } = createDemoClient({
    now: () => 0,
    tables: { students: [{ id: 'sample', full_name: 'Export fixture' }] },
  })
  client.mockResolvedValue({ from, auth: { getUser }, rpc })
  getUser.mockResolvedValue({ data: { user: { id: 'staff' } }, error: null })
  rpc.mockResolvedValue({ data: true, error: null })
})

it.each([
  ['client setup', client],
  ['user verification', getUser],
  ['permission check', rpc],
] as const)('returns a generic error if %s throws', async (_, step) => {
  step.mockRejectedValueOnce(new Error('private diagnostic'))
  const result = await GET()
  expect(result.status).toBe(500)
  expect(await result.text()).toBe('The export could not be generated. Please try again.')
  expect(result.headers.has('Content-Disposition')).toBe(false)
})

it('requires a verified user and an explicit grant', async () => {
  getUser.mockResolvedValueOnce({ data: { user: null }, error: null })
  expect((await GET()).status).toBe(401)
  getUser.mockResolvedValueOnce({ data: { user: { id: 'staff' } }, error: new Error('revoked') })
  expect((await GET()).status).toBe(401)
  rpc.mockResolvedValueOnce({ data: false, error: null })
  expect((await GET()).status).toBe(403)
  rpc.mockResolvedValueOnce({ data: true, error: new Error('permission check failed') })
  expect((await GET()).status).toBe(403)
})

it('returns a private ZIP with data after successful verification', async () => {
  const result = await GET()
  expect(result.status).toBe(200)
  expect(result.headers.get('Cache-Control')).toContain('no-store')
  const zip = await JSZip.loadAsync(await result.arrayBuffer())
  expect(await zip.file('students.csv')?.async('text')).toContain('sample,Export fixture,')
  expect(await zip.file('manifest.csv')?.async('text')).toContain('students.csv,students,1,')
})
