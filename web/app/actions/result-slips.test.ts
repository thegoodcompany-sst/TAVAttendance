import { beforeEach, expect, it, vi } from 'vitest'
import { DEMO_USER_ID } from '@/lib/demo/constants'
import { createDemoClient, type DemoDatabase } from '@/lib/demo/emulator'
import { acknowledgeSlip } from './result-slips'

const createClient = vi.hoisted(() => vi.fn())
vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', async original => ({
  ...await original<typeof import('@/lib/supabase/server')>(),
  createClient,
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

function setup(role: string) {
  const db: DemoDatabase = {
    now: Date.now,
    tables: {
      profiles: [{ id: DEMO_USER_ID, role }],
      result_slips: [
        { id: 'pending', acknowledged_at: null, acknowledged_by: null },
        { id: 'reviewed', acknowledged_at: '2026-01-01T00:00:00Z', acknowledged_by: 'other' },
      ],
    },
  }
  createClient.mockResolvedValue(createDemoClient(db))
  return db
}

beforeEach(() => vi.clearAllMocks())

it('accepts a review once and leaves a colleague’s acknowledgement intact', async () => {
  const db = setup('admin')
  const first = structuredClone(db.tables.result_slips[1])
  await expect(acknowledgeSlip('pending')).resolves.toEqual({ error: null })
  expect(db.tables.result_slips[0]).toMatchObject({ acknowledged_by: DEMO_USER_ID, acknowledged_at: expect.any(String) })
  for (const id of ['reviewed', 'missing', 'pending']) {
    expect((await acknowledgeSlip(id)).error).toContain('confirm')
  }
  expect(db.tables.result_slips[1]).toEqual(first)
})

it('does not let tutors acknowledge family uploads', async () => {
  const db = setup('tutor')
  expect((await acknowledgeSlip('pending')).error).toBeTruthy()
  expect(db.tables.result_slips[0].acknowledged_at).toBeNull()
})
