import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkSchema } from '../check-web-schema.mjs'

const schema = {
  columns: {
    students: ['id', 'full_name', 'is_active'],
    classes: ['id', 'name', 'is_study_space'],
    enrollments: ['student_id', 'class_id', 'is_active'],
    sessions: ['id', 'class_id', 'session_date'],
    marks: ['session_id', 'student_id', 'status'],
    report: ['id', 'class_id'],
  },
  routines: ['roster'], outputs: ['can_operate_today_session'], views: ['report'],
  foreignKeys: [
    { from: 'enrollments', to: 'classes', name: 'fk_class', column: 'class_id', inPrimaryKey: true },
    { from: 'enrollments', to: 'students', name: 'fk_student', column: 'student_id', inPrimaryKey: true },
    { from: 'sessions', to: 'classes', name: 'fk_session_class', column: 'class_id' },
    { from: 'marks', to: 'sessions', name: 'fk_session', column: 'session_id' },
    { from: 'marks', to: 'students', name: 'fk_pupil', column: 'student_id' },
  ],
}

function scan(t, source, metadata = schema) {
  const dir = mkdtempSync(join(tmpdir(), 'query-contract-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'query.ts'), source)
  mkdirSync(join(dir, '__tests__'))
  for (const name of ['query.test.tsx', 'query.spec.ts', 'query.d.ts', '__tests__/query.ts']) {
    writeFileSync(join(dir, name), "client.rpc('invalid_mock_rpc')")
  }
  return checkSchema(metadata, dir)
}

test('includes projected RPC fields, aggregate embeds and join hints', t => {
  assert.deepEqual(scan(t, `
    db.rpc('roster').select('id,can_operate_today_session').order('can_operate_today_session')
    db.from('enrollments').select('class:classes!fk_class!inner(id,name),students(count)').eq('class.name', name)
    db.from('classes').select('enrollments!class_id!left(count)')
    db.from('sessions').select('class:class_id(label:name)').not('class', 'is', null)
    db.from('report').select('classes(name)')
    db.from('students').select('classes!enrollments(name)')
  `), [])
})

test('rejects fields from another table or RPC at each literal call site', t => {
  const failures = scan(t, `
    db.from('classes').select('student:full_name')
    db.from('students').update(payload()).eq('class_id', key).select('id')
    db.from('students').select('can_operate_today_session')
    db.from('report').select('*').order('session_date', { ascending: false })
  `)
  assert.deepEqual(failures.map(f => f.split('unknown column ')[1]), [
    '"full_name" on classes', '"class_id" on students', '"can_operate_today_session" on students',
    '"session_date" on report',
  ])
})

test('tracks the full alias path through empty and aggregate embeds', t => {
  const query = `
    db.from('sessions').select(\`
      id, date:session_date::text, class:classes!inner(name, enrollments(count)),
      absent:marks(count, pupil:students!inner()), present:marks(total:count())
    \`, { count: 'exact' })
    .eq('class.is_study_space', false)
    .eq('class.enrollments.is_active', true)
    // Both aliases refer to the same relation.
    .eq('absent.pupil.is_active', true).eq('absent.status', 'absent')
    .in('present.status', ['present', 'late'])
    .order('name', { referencedTable: 'class' })
  `
  assert.deepEqual(scan(t, query), [])
  const failures = scan(t, query
    .replace('inner(name,', 'inner(session_date,')
    .replace('pupil.is_active', 'pupil.status')
    .replace('present.status', 'present.full_name')
    .replace("order('name'", "order('full_name'"))
  assert.equal(failures.length, 4)
  for (const item of ['"session_date" on classes', '"status" on students', '"full_name" on marks', '"full_name" on classes']) {
    assert.ok(failures.some(f => f.includes(item)))
  }
})

test('rejects an unrelated table and hints that exist on a different join', t => {
  const failures = scan(t, `
    db.from('sessions').select('students(full_name)')
    db.from('sessions').select('class:classes!fk_class(name)')
    db.from('enrollments').select('classes!student_id!inner(id)')
  `)
  assert.equal(failures.length, 3)
  assert.match(failures[0], /relation "students" from sessions/)
  assert.match(failures[1], /join hint "fk_class" for classes/)
  assert.match(failures[2], /join hint "student_id" for classes/)
})

test('checks filter paths only when the embed aliases can be resolved', t => {
  const failures = scan(t, `
    db.from('sessions').select('class:classes!inner()').eq('clas.is_study_space', false)
    db.from('sessions').select(dynamic).eq('anotherAlias.is_study_space', false)
  `)
  assert.equal(failures.length, 1)
  assert.match(failures[0], /embedded path "clas"/)
})

test('ignores comments, storage and dynamic expressions without leaking scope across calls', t => {
  assert.deepEqual(scan(t, `
    // db.from('students').select('name')
    /* db.rpc('stale_rpc') */
    const example = "db.from('missing')"
    db.storage.from('avatars')
    db.from('classes').select(\`id,\${extra},dynamic_alias\`).order('full_name', opts)
    db.from('students').select('part_' + field).eq(column, value)
    db.from(table).select('full_name')
    other.eq('class_id', id)
    db.from('classes').eq('name', lookup(db.from('students').select('full_name'))).select('name')
  `), [])
})

test('works when there are no views, RPC fields or foreign keys', t => {
  const metadata = { columns: { students: ['id'] }, routines: [], outputs: null, views: null, foreignKeys: null }
  assert.deepEqual(scan(t, "db.from('students').select('id')", metadata), [])
})

test('rejects missing tables, RPCs, fields and stale FK hints', t => {
  const failures = scan(t, `
    db.from('missing').select('class:classes!renamed_fk(name),incorrect').eq('class.wrong_column', 3)
    db.rpc('unknown_rpc')
  `)
  assert.equal(failures.length, 5)
  for (const item of ['missing', 'renamed_fk', 'incorrect', 'wrong_column', 'unknown_rpc']) {
    assert.ok(failures.some(f => f.includes('"' + item + '"')))
  }
})
