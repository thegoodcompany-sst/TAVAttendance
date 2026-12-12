import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient as makeClient } from '@supabase/supabase-js'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { setFeatureFlag } from './feature-flags'

const { identity } = vi.hoisted(() => ({ identity: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(), getVerifiedUser: identity }))

function fixture(result: unknown, superadmin = true, status = 200) {
  const changes: { method: string | undefined; body: unknown; key: string | null }[] = []
  vi.mocked(createClient).mockResolvedValue(makeClient('https://fixture.invalid', 'fixture', {
    accessToken: async () => 'fixture',
    global: {
      fetch: async (input, options) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/rpc/is_superadmin')) return Response.json(superadmin)
        if (!url.pathname.endsWith('/feature_flags')) throw new Error('Unexpected table')
        changes.push({
          method: options?.method, body: JSON.parse(String(options?.body)), key: url.searchParams.get('key'),
        })
        return Response.json(result, { status })
      },
    },
  }))
  return changes
}

describe('centre settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    identity.mockResolvedValue({ data: { user: { id: 'operator' } }, error: null })
  })

  it('rejects invalid input before making any request', async () => {
    expect((await setFeatureFlag('other', false)).error).toBeTruthy()
    expect((await setFeatureFlag('test_mode', 'false' as unknown as boolean)).error).toBeTruthy()
    expect(createClient).not.toHaveBeenCalled()
  })

  it('requires a verified, privileged account', async () => {
    const changes = fixture([], false)
    expect((await setFeatureFlag('qr_sign_in', true)).error).toBe('Not authorized.')
    identity.mockResolvedValueOnce({ data: { user: null }, error: new Error('expired') })
    expect((await setFeatureFlag('qr_sign_in', false)).error).toBe('Not authenticated.')
    expect(changes).toEqual([])
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('confirms the mutation in one request and refreshes dependent routes', async () => {
    const changes = fixture([{ key: 'awards', enabled: false }])
    expect(await setFeatureFlag('awards', false)).toEqual({ error: null })
    expect(changes).toEqual([{
      method: 'PATCH', body: { enabled: false, updated_at: expect.any(String) }, key: 'eq.awards',
    }])
    expect(revalidatePath).toHaveBeenCalledWith('/', 'layout')
  })

  it.each([
    { result: [], status: 200 },
    { result: [{ key: 'awards', enabled: false }], status: 200 },
    { result: [{ key: 'test_mode', enabled: true }], status: 200 },
    { result: { message: 'private details' }, status: 403 },
  ])('never reports success without a matching confirmation', async ({ result, status }) => {
    fixture(result, true, status)
    const { error } = await setFeatureFlag('awards', true)
    expect(error).toContain('Could not confirm')
    expect(error).not.toContain('private details')
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})
