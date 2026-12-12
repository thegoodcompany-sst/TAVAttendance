import { ESLint } from 'eslint'
import { expect, test } from 'vitest'

const lint = new ESLint()

test.each([
  ['components/list.tsx', "db.from('items').select()"],
  ['app/roster/load.ts', "client.rpc('roster')"],
  ['components/table.tsx', "import { createAdminClient } from '../lib/supabase/admin'"],
  ['app/roster/loader.ts', "await import('@/lib/supabase/admin')"],
  ['lib/queries/items.ts', "db.from('items').insert(row)"],
  ['lib/mobile-queries.ts', "db.from('items').delete()"],
])('%s rejects %s', { timeout: 20_000 }, async (filePath, code) => {
  const [result] = await lint.lintText(code, { filePath })
  expect(result.messages).toContainEqual(expect.objectContaining({ ruleId: 'no-restricted-syntax' }))
})

test.each([
  ['app/roster/load.ts', 'await getVerifiedUser(client)'],
  ['components/upload.tsx', "db.storage.from('bucket').upload(path, file)"],
  ['components/list.tsx', 'Array.from(items)'],
  ['lib/queries/items.ts', "db.from('items').select()"],
  ['app/actions/items.ts', "db.from('items').insert(row)"],
])('%s permits %s', async (filePath, code) => {
  const [result] = await lint.lintText(code, { filePath })
  expect(result.messages).toEqual([])
})
