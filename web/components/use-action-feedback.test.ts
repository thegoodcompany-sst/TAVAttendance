import { beforeEach, expect, it, vi } from 'vitest'
import { useActionFeedback } from './use-action-feedback'

const state = vi.hoisted(() => ({ setError: vi.fn(), tasks: [] as Promise<void>[] }))
vi.mock('react', () => ({
  useState: () => [null, state.setError],
  useTransition: () => [false, (task: () => Promise<void>) => state.tasks.push(task())],
  useRef: (current: boolean) => ({ current }),
}))

beforeEach(() => {
  state.setError.mockClear()
  state.tasks = []
})

it('blocks duplicate submissions before render and allows recovery after a lost response', async () => {
  const { run } = useActionFeedback('Check the result before trying again.')
  const action = vi.fn().mockRejectedValueOnce(new Error('private detail')).mockResolvedValue({ error: null })
  run(action)
  run(action)
  expect(action).toHaveBeenCalledOnce()
  await state.tasks[0]
  expect(state.setError).toHaveBeenLastCalledWith('Check the result before trying again.')
  run(action)
  await state.tasks[1]
  expect(action).toHaveBeenCalledTimes(2)
  expect(state.setError).toHaveBeenLastCalledWith(null)
})

it('keeps the server’s explicit error available until dismissed', async () => {
  const { run, clearError } = useActionFeedback('Unknown outcome')
  run(async () => ({ error: 'Permission denied' }))
  await state.tasks[0]
  expect(state.setError).toHaveBeenLastCalledWith('Permission denied')
  clearError()
  expect(state.setError).toHaveBeenLastCalledWith(null)
})
