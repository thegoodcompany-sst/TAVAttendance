import assert from 'node:assert/strict'
import test from 'node:test'
import { unboundedReads, violations } from '../check-web-reads.mjs'

const check = text => unboundedReads('reader.tsx', text)
const read = "db.from('students').select('id')"

test('checks each chain separately, including multiline TSX and dynamic table names', () => {
  const reads = check(`async function Page() {
    const [a, b] = await Promise.all([
      (db.from(table) as Builder)
        .select('id, sessions(*)')
        .eq('flag', 'literal .limit(10)').returns<Row[]>(),
      ${read}.single()
    ])
    return <div>{a.length}</div>
  }`)
  assert.deepEqual(reads, [{ key: 'web/reader.tsx Page table', line: 3 }])
})

test('accepts root bounds and head counts, ignores writes, storage and comments', () => {
  assert.deepEqual(check(`
    // ${read}
    const url = db.storage.from('photos').createSignedUrl(path, 60)
    db.from('classes').insert(input).select('id')
    db.from('classes').update(input).eq('id', id).select()
    db.from('students').select('*', { head: true, count: 'exact' })
    ${read}.maybeSingle()
    ${read}.single()
    ${read}.limit(1000)
    fetchRangePages('roster', (from, to) => ${read}.range(from, to))
    fetchCursorPages('roster', r => r.id, after => {
      const q = ${read}.order('id').limit(PAGE_SIZE)
      return after ? q.gt('id', after) : q
    })
  `), [])
})

test('follows local aliases, filters, and bounds added after construction', () => {
  assert.deepEqual(check(`
    const table = client.from(name)
    let q = table.select(columns)
    if (id) q = q.eq('id', id)
    const ordered = q.order('id')
    await ordered.range(start, end)
    let other = ${read}
    other = other.limit(10)
    await other
  `), [])
})

test('a conditional, shadowed, unrelated or later limit cannot forgive an unbounded read', () => {
  for (const body of [
    'if (some) q = q.limit(1); await q',
    '{ const q = other; await q.limit(1) } await q',
    'await q.eq("id", other.limit(1))',
    'await q; await q.limit(1)',
    'q.then(render); await q.limit(1)',
    'if (id) q = q.eq("student_id", id); await q',
    'return Promise.all([q, q.range(1, 2)])',
  ]) assert.equal(check(`let q = ${read}; ${body}`).length, 1, body)
})

test('rejects embedded-only and oversized bounds, fake pagination and non-head counts', () => {
  for (const expr of [
    `${read}.limit(5, {referencedTable: 'classes'})`,
    `${read}.range(0, 9, {foreignTable: 'classes'})`,
    `${read}.limit(1001)`, `${read}.range(0, 1000)`,
    `fetchRangePages('roster', () => ${read})`,
    "client.from('students').select('*', {count: 'exact', head: false})",
    "client['from']('students')['select']('*', {head: true, ...options})",
    "const table = db.from('students'); await table.select()",
  ]) assert.equal(check(expr).length, 1, expr)
})

test('a reason applies to just one adjacent read', () => {
  assert.deepEqual(check(`// bounded: four consent types per student
    ${read}; ${read}
    // bounded:
    ${read}
    // bounded: wrong line

    ${read}`).map(r => r.line), [2, 4, 7])
})

test('each baseline key covers one read only and must be removed when fixed', () => {
  const [entry] = check(`const roster = cache(async () => ${read})`)
  const baseline = ["web/reader.tsx roster 'students'"]
  assert.deepEqual(violations([entry], baseline), [])
  assert.deepEqual(violations([], [], baseline), [])
  assert.match(violations([entry], baseline, ['other'])[0], /Baseline cannot grow/)
  assert.match(violations([entry, entry], baseline).at(-1), /fetchCursorPages\/fetchRangePages.*\.limit\(n\).*bounded: reason/)
  assert.match(violations([], baseline)[0], /Remove resolved entry/)
})

// Local syntax cannot resolve computed method names, cross-function table factories,
// dynamic page sizes or whether a helper callback actually advances its cursor.
test('the rule checks root table reads only, excluding RPCs and embedded cardinality', () => {
  assert.deepEqual(check(`
    db.rpc('get_roster_for_date')
    db.from('sessions').select('attendance_records(*)').single()
  `), [])
})
