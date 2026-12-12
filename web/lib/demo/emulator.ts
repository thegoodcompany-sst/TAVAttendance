/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * A small in-memory stand-in for the subset of supabase-js that TAVA uses:
 * PostgREST-style `.from()` queries (filters, embeds, ordering, mutations),
 * the app's RPCs, `auth`, and `storage`. It never performs network I/O, so a
 * demo session cannot read from or write to the real database.
 */
import { NRIC_RE } from '../privacy'
import { isBirthDate, isTuitionDay, weekStartOf } from '../date'
import { attendancePct, calendarWindow, filterDatesByTuitionDay } from '../queries/analytics-helpers'
import { emptyJournal, recordChange, canPersistJournal, type DemoJournal } from './journal'
import { validDemoId, validDemoTables } from './journal-validation'
import { DEMO_USER_ID, DEMO_EMAIL } from './constants'
import { STUDY_SPACE_CLASS_ID, sgDate, type DemoRow, type DemoTables } from './seed'

export type DemoError = { message: string; code?: string; details?: string | null; hint?: string | null }
export type DemoResult<T = any> = { data: T; error: DemoError | null; count: number | null; status: number; statusText: string }

/** Foreign keys used for resource embedding: [childTable, column, parentTable]. */
const FOREIGN_KEYS: Array<[string, string, string]> = [
  ['attendance_records', 'session_id', 'sessions'],
  ['attendance_records', 'student_id', 'students'],
  ['sessions', 'class_id', 'classes'],
  ['enrollments', 'student_id', 'students'],
  ['enrollments', 'class_id', 'classes'],
  ['messages', 'student_id', 'students'],
  ['awards', 'student_id', 'students'],
  ['correction_requests', 'student_id', 'students'],
  ['result_slips', 'student_id', 'students'],
  ['student_results', 'student_id', 'students'],
  ['parent_student_links', 'student_id', 'students'],
  ['parent_student_links', 'parent_id', 'profiles'],
  ['class_tutor_assignments', 'class_id', 'classes'],
  ['class_tutor_assignments', 'tutor_id', 'profiles'],
  ['consent_records', 'student_id', 'students'],
  ['dismissals', 'student_id', 'students'],
  ['dismissals', 'session_id', 'sessions'],
]

/** Columns filled in by the "server" when a row is inserted. */
function insertDefaults(table: string, now: string): Record<string, unknown> {
  switch (table) {
    case 'attendance_records': return { marked_at: now, notes: null, late_reason: null, absence_informed: null }
    case 'messages': return { sent_at: now, read_at: null }
    case 'awards': return { awarded_at: now }
    case 'result_slips': return { uploaded_at: now, acknowledged_at: null }
    case 'students': return { is_active: true, avatar_url: null, created_at: now }
    case 'classes': return { is_active: true, is_study_space: false, created_at: now }
    case 'enrollments': return { is_active: true, enrolled_at: now }
    case 'sessions': return { created_at: now, started_at: null, ended_at: null, notes: null }
    case 'profiles': return { created_at: now }
    default: return { created_at: now }
  }
}

/** Fires for every successful demo mutation (used to persist the journal). */
export type DemoChange = { table: string; upserted: DemoRow[]; deleted: string[] }

export type DemoDatabase = {
  tables: DemoTables
  /** Wall clock used for server-assigned timestamps. */
  now: () => number
  journal?: DemoJournal
  onChange?: (change: DemoChange) => void
}

const ok = <T>(data: T, count: number | null = null, status = 200): DemoResult<T> =>
  ({ data, error: null, count, status, statusText: 'OK' })
const fail = (message: string, code = 'DEMO', status = 400): DemoResult<null> =>
  ({ data: null, error: { message, code, details: null, hint: null }, count: null, status, statusText: 'Error' })

/** Stage the entire operation, including multi-table RPCs, before publishing it. */
function transact(db: DemoDatabase, run: () => DemoResult): DemoResult {
  const tables = db.tables
  const onChange = db.onChange
  const changes: DemoChange[] = []
  db.tables = structuredClone(tables)
  db.onChange = change => changes.push(structuredClone(change))
  let candidate: DemoTables
  let journal: DemoJournal
  let result: DemoResult
  try {
    result = run()
    if (result.error || !changes.length) return result
    journal = structuredClone(db.journal ?? emptyJournal())
    for (const change of changes) recordChange(journal, change)
    if (!validDemoTables(db.tables) || !canPersistJournal(journal)) {
      return fail('Demo persistence limit exceeded or invalid data. Your previous changes have been kept.')
    }
    candidate = db.tables
  } finally {
    db.tables = tables
    db.onChange = onChange
  }
  db.tables = candidate
  db.journal = journal
  for (const change of changes) onChange?.(change)
  return result
}

function newId(): string {
  return globalThis.crypto.randomUUID()
}

// ── Select parsing ─────────────────────────────────────────────────────────

type SelectNode = {
  columns: string[] | '*'
  embeds: EmbedNode[]
}
type EmbedNode = {
  alias: string
  table: string
  inner: boolean
  select: SelectNode
}

function splitTopLevel(input: string, separator = ','): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const ch of input) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === separator && depth === 0) {
      parts.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) parts.push(current)
  return parts.map(p => p.trim()).filter(Boolean)
}

export function parseSelect(select: string | undefined): SelectNode {
  const source = (select ?? '*').replace(/\s+/g, ' ').trim() || '*'
  const node: SelectNode = { columns: [], embeds: [] }
  for (const part of splitTopLevel(source)) {
    const open = part.indexOf('(')
    if (open >= 0 && part.endsWith(')')) {
      const head = part.slice(0, open).trim()
      const inside = part.slice(open + 1, -1)
      const [aliasPart, tablePart] = head.includes(':') ? head.split(':') : [head, head]
      const [table, ...hints] = tablePart.trim().split('!')
      node.embeds.push({
        alias: aliasPart.trim(),
        table: table.trim(),
        inner: hints.includes('inner'),
        select: inside.trim() ? parseSelect(inside) : { columns: [], embeds: [] },
      })
    } else if (part === '*') {
      node.columns = '*'
    } else if (node.columns !== '*') {
      // `alias:column` and casts (`col::text`) are reduced to the column name.
      const name = part.includes(':') && !part.includes('::') ? part.split(':')[1] : part.split('::')[0]
      node.columns.push(name.trim())
    }
  }
  if (Array.isArray(node.columns) && node.columns.length === 0 && node.embeds.length === 0) node.columns = '*'
  return node
}

// ── Filters ────────────────────────────────────────────────────────────────

type Filter = { path: string[]; op: string; value: unknown; negate?: boolean }
type OrGroup = { kind: 'or' | 'and'; items: Array<Filter | OrGroup> }

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0
  if (a === null || a === undefined) return 1
  if (b === null || b === undefined) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'boolean' || typeof b === 'boolean') return String(a).localeCompare(String(b))
  const na = Number(a)
  const nb = Number(b)
  if (typeof a !== 'string' || typeof b !== 'string') {
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
  }
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}

function coerce(raw: string): unknown {
  if (raw === 'null') return null
  if (raw === 'true') return true
  if (raw === 'false') return false
  return raw
}

function loose(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || a === undefined || b === null || b === undefined) return false
  return String(a) === String(b)
}

function testValue(cell: unknown, op: string, value: unknown): boolean {
  switch (op) {
    case 'eq': return loose(cell, value)
    case 'neq': return !loose(cell, value)
    case 'gt': return cell !== null && cell !== undefined && compare(cell, value) > 0
    case 'gte': return cell !== null && cell !== undefined && compare(cell, value) >= 0
    case 'lt': return cell !== null && cell !== undefined && compare(cell, value) < 0
    case 'lte': return cell !== null && cell !== undefined && compare(cell, value) <= 0
    case 'in': return (value as unknown[]).some(v => loose(cell, v))
    case 'is': return value === null ? cell === null || cell === undefined : cell === value
    case 'like':
    case 'ilike': {
      const pattern = String(value).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')
      return new RegExp(`^${pattern}$`, op === 'ilike' ? 'i' : '').test(String(cell ?? ''))
    }
    default: return true
  }
}

function parseLogic(expr: string): OrGroup['items'] {
  return splitTopLevel(expr).map(part => {
    const logic = part.match(/^(and|or)\((.*)\)$/)
    if (logic) return { kind: logic[1] as 'and' | 'or', items: parseLogic(logic[2]) }
    const [column, ...rest] = part.split('.')
    let op = rest.shift() ?? 'eq'
    let negate = false
    if (op === 'not') {
      negate = true
      op = rest.shift() ?? 'eq'
    }
    const rawValue = rest.join('.')
    const value = op === 'in'
      ? rawValue.replace(/^\(|\)$/g, '').split(',').map(v => coerce(v.trim().replace(/^"|"$/g, '')))
      : coerce(rawValue)
    return { path: [column], op, value, negate }
  })
}

function getPath(row: any, path: string[]): unknown {
  let cur = row
  for (const key of path) {
    if (cur === null || cur === undefined) return undefined
    cur = cur[key]
  }
  return cur
}

function evalLogic(row: DemoRow, node: Filter | OrGroup): boolean {
  if ('kind' in node) {
    return node.kind === 'or' ? node.items.some(item => evalLogic(row, item)) : node.items.every(item => evalLogic(row, item))
  }
  const result = testValue(getPath(row, node.path), node.op, node.value)
  return node.negate ? !result : result
}

// ── Query builder ──────────────────────────────────────────────────────────

type Mode = 'select' | 'insert' | 'update' | 'upsert' | 'delete'

class DemoQuery implements PromiseLike<DemoResult> {
  private mode: Mode = 'select'
  private selectText: string | undefined = '*'
  private returning = false
  private filters: Filter[] = []
  private logic: OrGroup[] = []
  private orders: Array<{ path: string[]; ascending: boolean; nullsFirst: boolean }> = []
  private limitN: number | null = null
  private rangeFrom: number | null = null
  private rangeTo: number | null = null
  private singleMode: 'single' | 'maybe' | null = null
  private payload: Record<string, unknown>[] = []
  private onConflict: string[] = []
  private ignoreDuplicates = false
  private countMode: string | null = null
  private head = false

  constructor(private readonly db: DemoDatabase, private readonly table: string) {}

  select(columns?: string, options?: { count?: string; head?: boolean }) {
    if (this.mode === 'select') {
      this.selectText = columns ?? '*'
    } else {
      this.returning = true
      this.selectText = columns ?? '*'
    }
    if (options?.count) this.countMode = options.count
    if (options?.head) this.head = true
    return this
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[]) {
    this.mode = 'insert'
    this.payload = Array.isArray(values) ? values : [values]
    return this
  }

  upsert(values: Record<string, unknown> | Record<string, unknown>[], options?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.mode = 'upsert'
    this.payload = Array.isArray(values) ? values : [values]
    this.onConflict = (options?.onConflict ?? 'id').split(',').map(s => s.trim())
    this.ignoreDuplicates = options?.ignoreDuplicates ?? false
    return this
  }

  update(values: Record<string, unknown>) {
    this.mode = 'update'
    this.payload = [values]
    return this
  }

  delete() {
    this.mode = 'delete'
    return this
  }

  private add(column: string, op: string, value: unknown, negate = false) {
    this.filters.push({ path: column.split('.'), op, value, negate })
    return this
  }

  eq(column: string, value: unknown) { return this.add(column, 'eq', value) }
  neq(column: string, value: unknown) { return this.add(column, 'neq', value) }
  gt(column: string, value: unknown) { return this.add(column, 'gt', value) }
  gte(column: string, value: unknown) { return this.add(column, 'gte', value) }
  lt(column: string, value: unknown) { return this.add(column, 'lt', value) }
  lte(column: string, value: unknown) { return this.add(column, 'lte', value) }
  like(column: string, value: unknown) { return this.add(column, 'like', value) }
  ilike(column: string, value: unknown) { return this.add(column, 'ilike', value) }
  is(column: string, value: unknown) { return this.add(column, 'is', value) }
  in(column: string, values: readonly unknown[]) { return this.add(column, 'in', [...values]) }
  not(column: string, op: string, value: unknown) {
    const parsed = op === 'in' && typeof value === 'string'
      ? value.replace(/^\(|\)$/g, '').split(',').map(v => coerce(v.trim()))
      : op === 'is' && value === 'null' ? null : value
    return this.add(column, op, parsed, true)
  }
  match(query: Record<string, unknown>) {
    for (const [k, v] of Object.entries(query)) this.add(k, 'eq', v)
    return this
  }
  filter(column: string, op: string, value: unknown) {
    if (op.startsWith('not.')) return this.add(column, op.slice(4), value, true)
    return this.add(column, op, value)
  }
  or(expression: string) {
    this.logic.push({ kind: 'or', items: parseLogic(expression) })
    return this
  }
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean; referencedTable?: string; foreignTable?: string }) {
    const ascending = options?.ascending ?? true
    this.orders.push({ path: column.split('.'), ascending, nullsFirst: options?.nullsFirst ?? !ascending })
    return this
  }
  limit(n: number) { this.limitN = n; return this }
  range(from: number, to: number) { this.rangeFrom = from; this.rangeTo = to; return this }
  single() { this.singleMode = 'single'; return this }
  maybeSingle() { this.singleMode = 'maybe'; return this }
  abortSignal() { return this }
  returns() { return this }
  overrideTypes() { return this }
  throwOnError() { return this }

  then<TResult1 = DemoResult, TResult2 = never>(
    onfulfilled?: ((value: DemoResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    let result: DemoResult
    try {
      result = this.mode === 'select' ? this.execute() : transact(this.db, () => this.execute())
    } catch (error) {
      result = fail(error instanceof Error ? error.message : 'Demo query failed')
    }
    return Promise.resolve(result).then(onfulfilled, onrejected)
  }

  private rows(): DemoRow[] {
    return readTable(this.db, this.table)
  }

  private matching(rows: DemoRow[]): DemoRow[] {
    const own = this.filters.filter(f => f.path.length === 1)
    return rows.filter(row => own.every(f => evalLogic(row, f)) && this.logic.every(group => evalLogic(row, group)))
  }

  private execute(): DemoResult {
    switch (this.mode) {
      case 'select': return this.shape(this.matching(this.rows()))
      case 'insert': return this.runInsert(false)
      case 'upsert': return this.runInsert(true)
      case 'update': return this.runUpdate()
      case 'delete': return this.runDelete()
    }
  }

  private shape(rows: DemoRow[]): DemoResult {
    const node = parseSelect(this.selectText)
    const budget = { rows: 5000, scans: 100000, bytes: 1024 * 1024 }
    const project = projector(this.db, this.table, node, this.filters.filter(f => f.path.length > 1), budget)
    let out = rows
      .map(project)
      .filter((r): r is Record<string, unknown> => r !== null)

    for (const order of [...this.orders].reverse()) {
      out = [...out].sort((a, b) => {
        const av = getPath(a, order.path) ?? getPath(rowsById(rows, a), order.path)
        const bv = getPath(b, order.path) ?? getPath(rowsById(rows, b), order.path)
        const aNull = av === null || av === undefined
        const bNull = bv === null || bv === undefined
        if (aNull || bNull) {
          if (aNull && bNull) return 0
          return aNull === order.nullsFirst ? -1 : 1
        }
        const c = compare(av, bv)
        return order.ascending ? c : -c
      })
    }
    const count = out.length
    if (this.rangeFrom !== null && this.rangeTo !== null) out = out.slice(this.rangeFrom, this.rangeTo + 1)
    if (this.limitN !== null) out = out.slice(0, this.limitN)
    if (this.head) return ok(null, count)
    if (this.singleMode) {
      if (out.length === 1) return ok(out[0], this.countMode ? count : null)
      if (out.length === 0 && this.singleMode === 'maybe') return ok(null, this.countMode ? 0 : null)
      return { ...fail('JSON object requested, multiple (or no) rows returned', 'PGRST116', 406) }
    }
    return ok(out, this.countMode ? count : null)
  }

  private runInsert(upsert: boolean): DemoResult {
    const nowIso = new Date(this.db.now()).toISOString()
    const table = mutableTable(this.db, this.table)
    const written: DemoRow[] = []
    for (const values of this.payload) {
      if (upsert) {
        const existing = table.find(row => this.onConflict.every(col => loose(row[col], values[col])))
        if (existing) {
          if (this.ignoreDuplicates) continue
          Object.assign(existing, values)
          written.push(existing)
          continue
        }
      }
      const row = { ...insertDefaults(this.table, nowIso), id: newId(), ...values } as DemoRow
      if (this.table === 'messages' || this.table === 'result_slips' || this.table === 'awards') {
        if (row.sender_id === undefined && this.table === 'messages') row.sender_id = DEMO_USER_ID
      }
      table.push(row)
      written.push(row)
    }
    if (written.length) this.db.onChange?.({ table: this.table, upserted: written, deleted: [] })
    if (!this.returning) return ok(null, null, 201)
    return this.shape(written)
  }

  private runUpdate(): DemoResult {
    const table = mutableTable(this.db, this.table)
    const matched = this.matching(table)
    if (this.table === 'attendance_records' && this.payload[0].status === 'absent'
      && matched.some(row => hasDismissal(this.db, row.session_id, row.student_id))) {
      return fail('Undo dismissal before marking absent', 'TA003')
    }
    for (const row of matched) Object.assign(row, this.payload[0])
    if (matched.length) this.db.onChange?.({ table: this.table, upserted: matched, deleted: [] })
    if (!this.returning) return ok(null, null, 204)
    return this.shape(matched)
  }

  private runDelete(): DemoResult {
    const table = mutableTable(this.db, this.table)
    const matched = this.matching(table)
    const ids = new Set(matched.map(r => r.id))
    this.db.tables[this.table] = table.filter(row => !ids.has(row.id))
    if (matched.length) this.db.onChange?.({ table: this.table, upserted: [], deleted: [...ids] })
    if (!this.returning) return ok(null, null, 204)
    return this.shape(matched)
  }
}

function hasDismissal(db: DemoDatabase, sessionId: unknown, studentId: unknown) {
  return readTable(db, 'dismissals').some(row =>
    row.session_id === sessionId && row.student_id === studentId && row.dismissed_at != null)
}

function rowsById(rows: DemoRow[], shaped: Record<string, unknown>): DemoRow | undefined {
  return shaped && typeof shaped.id === 'string' ? rows.find(r => r.id === shaped.id) : undefined
}

function mutableTable(db: DemoDatabase, table: string): DemoRow[] {
  if (VIEWS[table]) throw new Error(`${table} is read-only in demo mode`)
  db.tables[table] ??= []
  return db.tables[table]
}

type ProjectionBudget = { rows: number; scans: number; bytes: number }

function spend(budget: ProjectionBudget, kind: keyof ProjectionBudget, amount: number) {
  budget[kind] -= amount
  if (budget[kind] < 0) throw new Error('Demo query expansion limit exceeded; reset the demo to continue.')
}

type Projected = Record<string, unknown>
type Projector = (row: DemoRow) => Projected | null

function filterOnly({ select }: EmbedNode): boolean {
  return !select.columns.length && select.embeds.every(filterOnly)
}

// Retain the original find/filter scan charges even when a lookup hits an index.
function parentLookup(rows: DemoRow[], budget: ProjectionBudget) {
  const positions = new Map<unknown, number>()
  let scanned = 0
  return (id: unknown) => {
    const at = positions.get(id)
    spend(budget, 'scans', at === undefined ? scanned : at + 1)
    if (at !== undefined) return rows[at]
    while (scanned < rows.length) {
      spend(budget, 'scans', 1)
      const position = scanned++
      const row = rows[position]
      const key = row.id
      if (!positions.has(key)) positions.set(key, position)
      if (key === id) return row
    }
    return null
  }
}

function groupChildren(rows: DemoRow[], column: string) {
  const groups = new Map<unknown, DemoRow[]>()
  for (const row of rows) {
    const key = row[column]
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return groups
}

/** Build the filter paths and relation indexes once per query, including returning writes. */
function projector(db: DemoDatabase, table: string, node: SelectNode, nested: Filter[], budget: ProjectionBudget): Projector {
  const childIndexes = new Map<string, ReturnType<typeof groupChildren>>()
  const embeds = node.embeds.map(embed => {
    const childFilters = nested
      .filter(f => f.path[0] === embed.alias || f.path[0] === embed.table)
      .map(f => ({ ...f, path: f.path.slice(1) }))
    const own = childFilters.filter(f => f.path.length === 1)
    const deeper = childFilters.filter(f => f.path.length > 1)
    const passes = (child: DemoRow) => own.every(f => evalLogic(child, f))
    const hidden = filterOnly(embed)
    const { columns } = embed.select
    const countOnly = columns.length === 1 && columns[0] === 'count' && embed.select.embeds.every(filterOnly)
    const select = countOnly ? { ...embed.select, columns: [] } : embed.select
    const project = projector(db, embed.table, select, deeper, budget)

    const toOne = FOREIGN_KEYS.find(([child, , parent]) => child === table && parent === embed.table)
    if (toOne) {
      const [, column] = toOne
      const lookup = parentLookup(readTable(db, embed.table), budget)
      return (row: DemoRow, out: Projected) => {
        const parent = lookup(row[column])
        const value = parent && passes(parent) ? project(parent) : null
        if (!hidden) out[embed.alias] = value
        return !embed.inner || value !== null
      }
    }

    const toMany = FOREIGN_KEYS.find(([child, , parent]) => child === embed.table && parent === table)
    if (!toMany) throw new Error(`Could not find a relationship between '${table}' and '${embed.table}' (demo)`)
    const [, column] = toMany
    const children = readTable(db, embed.table)
    return (row: DemoRow, out: Projected) => {
      spend(budget, 'scans', children.length)
      let groups = childIndexes.get(embed.table)
      if (!groups) {
        groups = groupChildren(children, column)
        childIndexes.set(embed.table, groups)
      }
      let count = 0
      const matches: Projected[] = []
      for (const child of groups.get(row.id) ?? []) {
        if (!passes(child)) continue
        const value = project(child)
        if (!value) continue
        count++
        if (!countOnly && !hidden) matches.push(value)
      }
      if (countOnly) {
        const aggregate = { count }
        spend(budget, 'rows', 1)
        spend(budget, 'bytes', Buffer.byteLength(JSON.stringify(aggregate), 'utf8'))
        matches.push(aggregate)
      }
      if (!hidden) out[embed.alias] = matches
      return !embed.inner || count > 0
    }
  })

  return row => {
    spend(budget, 'rows', 1)
    const out: Projected = {}
    if (node.columns === '*') Object.assign(out, row)
    else for (const col of node.columns) out[col] = row[col] ?? null
    spend(budget, 'bytes', Buffer.byteLength(JSON.stringify(out), 'utf8'))
    for (const embed of embeds) if (!embed(row, out)) return null
    return out
  }
}

// ── Views ──────────────────────────────────────────────────────────────────

const VIEWS: Record<string, (db: DemoDatabase) => DemoRow[]> = {
  attendance_summary: db => {
    const classes = new Map(readTable(db, 'classes').map(c => [c.id, c]))
    const students = new Map(readTable(db, 'students').map(s => [s.id, s]))
    const sessions = new Map(readTable(db, 'sessions').map(s => [s.id, s]))
    const agg = new Map<string, DemoRow>()
    for (const r of readTable(db, 'attendance_records')) {
      const session = sessions.get(r.session_id as string)
      const cls = session && classes.get(session.class_id as string)
      const student = students.get(r.student_id as string)
      if (!session || !cls || !student) continue
      if (cls.is_study_space || !cls.is_active || !student.is_active) continue
      const key = `${student.id}:${cls.id}`
      const row = agg.get(key) ?? {
        id: key, student_id: student.id, student_name: student.full_name, class_id: cls.id, class_name: cls.name,
        total_sessions: 0, present_count: 0, late_count: 0, absent_count: 0, attendance_pct: null,
      }
      row.total_sessions = (row.total_sessions as number) + 1
      const field = `${r.status}_count`
      row[field] = ((row[field] as number) ?? 0) + 1
      agg.set(key, row)
    }
    for (const row of agg.values()) {
      const total = row.total_sessions as number
      row.attendance_pct = total ? attendancePct((row.present_count as number) + (row.late_count as number), total) : null
    }
    return [...agg.values()]
  },
  current_consent: db => {
    const latest = new Map<string, DemoRow>()
    for (const r of readTable(db, 'consent_records')) {
      const key = `${r.student_id}:${r.consent_type}`
      const prev = latest.get(key)
      if (!prev || String(r.created_at) >= String(prev.created_at)) latest.set(key, r)
    }
    return [...latest.values()]
  },
  app_events_daily: () => [],
}

function readTable(db: DemoDatabase, table: string): DemoRow[] {
  const view = VIEWS[table]
  if (view) return view(db)
  return db.tables[table] ?? []
}

// ── RPCs ───────────────────────────────────────────────────────────────────

type RpcHandler = (db: DemoDatabase, args: Record<string, any>) => DemoResult

function today(db: DemoDatabase): string {
  return sgDate(db.now())
}

function change(db: DemoDatabase, table: string, upserted: DemoRow[], deleted: string[] = []) {
  db.onChange?.({ table, upserted, deleted })
}

function enrolledOn(enrollment: DemoRow, date: string): boolean {
  if (enrollment.enrolled_at == null) return enrollment.is_active === true
  return sgDate(Date.parse(String(enrollment.enrolled_at))) <= date
    && (enrollment.unenrolled_at == null || sgDate(Date.parse(String(enrollment.unenrolled_at))) >= date)
}

function rosterFor(db: DemoDatabase, sessionId: string, scope: 'session' | 'active' = 'session'): DemoRow[] | null {
  const session = readTable(db, 'sessions').find(s => s.id === sessionId)
  if (!session) return null
  const enrolled = new Set(readTable(db, 'enrollments')
    .filter(e => e.class_id === session.class_id && (scope === 'active' ? e.is_active : enrolledOn(e, String(session.session_date))))
    .map(e => e.student_id))
  const records = new Map(readTable(db, 'attendance_records')
    .filter(r => r.session_id === sessionId).map(r => [r.student_id, r]))
  return readTable(db, 'students')
    .filter(s => s.is_active && enrolled.has(s.id))
    .sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)))
    .map(s => {
      const r = records.get(s.id)
      return {
        id: s.id,
        student_id: s.id,
        full_name: s.full_name,
        attendance_id: r?.id ?? null,
        status: r?.status ?? null,
        marked_at: r?.marked_at ?? null,
        notes: r?.notes ?? null,
        late_reason: r?.late_reason ?? null,
        absence_informed: r?.absence_informed ?? null,
        avatar_url: s.avatar_url ?? null,
      }
    })
}

function kioskSessions(db: DemoDatabase, date: string) {
  const classes = new Map(readTable(db, 'classes')
    .filter(c => c.is_active && !c.is_study_space).map(c => [c.id, c]))
  const sessions = new Map<string, { session: DemoRow; course: DemoRow }>()
  for (const session of readTable(db, 'sessions')) {
    const course = classes.get(String(session.class_id))
    if (course && session.session_date === date) sessions.set(session.id, { session, course })
  }
  return sessions
}

function kioskSignInStatus(session: DemoRow, course: DemoRow, now: number) {
  if (session.started_at && now > Date.parse(String(session.started_at))) return 'late'
  const time = String(course.schedule_time ?? '').slice(0, 5)
  return time && now > Date.parse(`${session.session_date}T${time}+08:00`) ? 'late' : 'present'
}

const mutationUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function kioskReceipt(session_id: string, row?: DemoRow) {
  return {
    session_id,
    status: row?.status ?? null,
    marked_at: row?.marked_at ?? null,
    absence_informed: row?.absence_informed ?? null,
    late_reason: row?.late_reason ?? null,
  }
}

const applyKioskAttendance: RpcHandler = (db, args) => {
  const { p_student_id: student, p_sessions: targets, p_action: action, p_absence_informed: informed } = args
  if (!validDemoId(student) || !Array.isArray(targets) || targets.length < 1 || targets.length > 100
    || !['sign_in', 'present', 'late', 'absent', 'clear'].includes(action)
    || (informed != null && (action !== 'absent' || typeof informed !== 'boolean'))) {
    return fail('Invalid kiosk request', '22023')
  }
  const mutations = new Set<string>()
  const requests = new Map<string, { mutation: string; observed: string | null; reason?: string }>()
  for (const target of targets) {
    const { session_id: id, observed_marked_at: observed, client_mutation_id: key, late_reason: reason } = target ?? {}
    const mutation = typeof key === 'string' ? key.toLowerCase() : ''
    if (!validDemoId(id) || requests.has(id) || !mutationUuid.test(mutation) || mutations.has(mutation)
      || (reason != null && (typeof reason !== 'string' || action !== 'late'))
      || (observed !== null && (typeof observed !== 'string' || !Number.isFinite(Date.parse(observed))))) {
      return fail('Invalid kiosk target', '22023')
    }
    const trimmed = reason?.trim()
    if (trimmed && [...trimmed].length > 1000) return fail('Late reason is too long', '22001')
    if (trimmed && NRIC_RE.test(trimmed)) return fail('Late reason appears to contain an NRIC/FIN.', '23514')
    mutations.add(mutation)
    requests.set(id, { mutation, observed, reason: trimmed })
  }

  const now = db.now()
  const date = sgDate(now)
  const sessions = kioskSessions(db, date)
  if (!readTable(db, 'students').some(s => s.id === student && s.is_active)) return fail('Inactive student', '23514')
  const enrolled = new Set(readTable(db, 'enrollments')
    .filter(e => e.student_id === student && enrolledOn(e, date)).map(e => e.class_id))
  const records = mutableTable(db, 'attendance_records')
  const receipts = mutableTable(db, 'attendance_mutation_receipts')
  const marks = new Map(records.filter(r => r.student_id === student).map(r => [r.session_id, r]))
  const used = new Set(records.map(r => r.client_mutation_id))
  const prior = new Map(receipts.map(r => [r.id, r]))
  const accepted: DemoRow[] = []
  const written: DemoRow[] = []
  const deleted: string[] = []
  const results = []
  for (const session_id of [...requests.keys()].sort()) {
    const target = sessions.get(session_id)
    if (!target || !enrolled.has(target.course.id)) return fail('Ineligible kiosk session', '23514')
    if (target.session.ended_at != null) return fail('Session has ended', 'TA001')
    if ((action === 'clear' || action === 'absent') && hasDismissal(db, session_id, student)) {
      return fail('Undo dismissal before changing attendance', 'TA003')
    }
    const { mutation, observed, reason } = requests.get(session_id)!
    const record = marks.get(session_id)
    const receipt = prior.get(mutation)
    if (receipt) {
      if (receipt.actor_id !== DEMO_USER_ID || receipt.session_id !== session_id || receipt.student_id !== student) {
        return fail('Attendance mutation collision', '23505')
      }
      results.push(kioskReceipt(session_id, record))
      continue
    }
    if (used.has(mutation)) return fail('Attendance mutation collision', '23505')
    const stale = observed === null ? !!record : record?.marked_at !== observed
    if (stale || (action === 'sign_in' && record && record.status !== 'absent')) {
      return fail('Attendance has changed', 'TA002')
    }

    accepted.push({ id: mutation, actor_id: DEMO_USER_ID, session_id, student_id: student })
    if (action === 'clear') {
      if (record) deleted.push(record.id)
      results.push(kioskReceipt(session_id))
      continue
    }
    const status = action === 'sign_in' ? kioskSignInStatus(target.session, target.course, now) : action
    // A demo clock has millisecond resolution. Consecutive edits still need distinct versions.
    const marked = observed === null ? now : Math.max(now, Date.parse(observed) + 1)
    const row = record ?? { id: newId(), session_id, student_id: student, notes: null }
    Object.assign(row, {
      status, marked_by: DEMO_USER_ID, marked_at: new Date(marked).toISOString(), client_mutation_id: mutation,
      absence_informed: informed ?? null,
      late_reason: status === 'late' ? (reason ?? record?.late_reason) || null : null,
    })
    if (!record) records.push(row)
    written.push(row)
    results.push(kioskReceipt(session_id, row))
  }
  if (deleted.length) db.tables.attendance_records = records.filter(r => !deleted.includes(r.id))
  if (written.length || deleted.length) change(db, 'attendance_records', written, deleted)
  if (accepted.length) {
    receipts.push(...accepted)
    change(db, 'attendance_mutation_receipts', accepted)
  }
  return ok(results)
}

function getOrCreateSession(db: DemoDatabase, classId: string): DemoRow {
  const date = today(db)
  const sessions = mutableTable(db, 'sessions')
  const existing = sessions.find(s => s.class_id === classId && s.session_date === date)
  if (existing) return existing
  const row: DemoRow = {
    id: newId(), class_id: classId, session_date: date, topic: null, notes: null,
    started_at: null, ended_at: null, sub_tutor_id: null, created_at: new Date(db.now()).toISOString(),
  }
  sessions.push(row)
  change(db, 'sessions', [row])
  return row
}

const attendanceTrends: RpcHandler = (db, { p_today, p_weeks, p_monthly }) => {
  const current = `${p_today.slice(0, 7)}-01`
  const previous = new Date(current)
  previous.setUTCMonth(previous.getUTCMonth() - 1)
  const previousStart = previous.toISOString().slice(0, 10)
  const firstWeek = new Date(weekStartOf(p_today))
  firstWeek.setUTCDate(firstWeek.getUTCDate() - 7 * (p_weeks - 1))
  const weeklyStart = firstWeek.toISOString().slice(0, 10)

  const testMode = readTable(db, 'feature_flags').some(row => row.key === 'test_mode' && row.enabled)
  const classes = new Set(readTable(db, 'classes').filter(c => c.is_active && !c.is_study_space).map(c => c.id))
  const students = new Map(readTable(db, 'students').filter(s => s.is_active).map(s => [s.id, {
    student_id: s.id, student_name: s.full_name,
    current_total: 0, current_attended: 0, previous_total: 0, previous_attended: 0,
  }]))
  const sessions = new Map<string, { month: 'current' | 'previous' | null, week: string | null }>()
  for (const session of readTable(db, 'sessions')) {
    const date = session.session_date as string
    if (!classes.has(session.class_id as string) || date > p_today) continue
    if (!testMode && !isTuitionDay(date)) continue
    const month = p_monthly && date >= previousStart ? (date >= current ? 'current' : 'previous') : null
    const week = p_weeks > 0 && date >= weeklyStart ? weekStartOf(date) : null
    if (month || week) sessions.set(session.id, { month, week })
  }

  const weeks = new Map<string, { week_start: string, total: number, attended: number }>()
  for (const mark of readTable(db, 'attendance_records')) {
    const session = sessions.get(mark.session_id as string)
    const student = students.get(mark.student_id as string)
    if (!session || !student) continue
    const attended = Number(mark.status === 'present' || mark.status === 'late')
    if (session.month) {
      student[`${session.month}_total`]++
      student[`${session.month}_attended`] += attended
    }
    if (session.week) {
      const bucket = weeks.get(session.week) ?? { week_start: session.week, total: 0, attended: 0 }
      bucket.total++
      bucket.attended += attended
      weeks.set(session.week, bucket)
    }
  }
  return ok({
    monthly: [...students.values()].filter(s => s.current_total && s.previous_total)
      .sort((a, b) => a.student_id.localeCompare(b.student_id)),
    weekly: [...weeks.values()].sort((a, b) => a.week_start.localeCompare(b.week_start)),
  })
}

function tuitionSessions(db: DemoDatabase, dates: Set<string>) {
  const classes = new Map(readTable(db, 'classes').filter(c => !c.is_study_space).map(c => [c.id, c]))
  return readTable(db, 'sessions').flatMap(session => {
    if (!dates.has(String(session.session_date))) return []
    const course = classes.get(String(session.class_id))
    return course ? [{ session, course }] : []
  })
}

function rosterForDate(db: DemoDatabase, tuition: ReturnType<typeof tuitionSessions>, date: string) {
  const sessions = []
  const rank: Record<string, number> = { late: 3, present: 2, absent: 1 }
  const merged = new Map<string, DemoRow>()
  for (const { session, course } of tuition) {
    if (session.session_date !== date) continue
    const roster = rosterFor(db, session.id, 'active') ?? []
    sessions.push({ session, course, totalEnrolled: roster.length })
    const className = String(course.name ?? 'Class')
    for (const r of roster) {
      const prev = merged.get(r.student_id as string)
      if (!prev) {
        merged.set(r.student_id as string, { id: r.student_id as string, student_id: r.student_id, full_name: r.full_name, class_names: [className], status: r.status, marked_at: r.marked_at })
      } else {
        (prev.class_names as string[]).push(className)
        if (r.status && (!prev.status || rank[r.status as string] > rank[prev.status as string])) prev.status = r.status
        if (r.marked_at && (!prev.marked_at || String(r.marked_at) > String(prev.marked_at))) prev.marked_at = r.marked_at
      }
    }
  }
  return { roster: [...merged.values()], sessions }
}

function dashboardCounts(rows: DemoRow[], total: number) {
  const presentCount = rows.filter(row => row.status === 'present').length
  const lateCount = rows.filter(row => row.status === 'late').length
  const absentCount = rows.filter(row => row.status === 'absent').length
  return { presentCount, lateCount, absentCount, notHereCount: Math.max(0, total - presentCount - lateCount - absentCount) }
}

const staffDashboard: RpcHandler = (db, { p_date }) => {
  const timestamp = Date.parse(`${p_date}T00:00:00Z`)
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== p_date) {
    return fail('invalid dashboard date', '22023')
  }
  const flags = new Set(readTable(db, 'feature_flags').filter(row => row.enabled === true).map(row => row.key))
  const showNotes = flags.has('session_notes')
  const dates = filterDatesByTuitionDay(calendarWindow(p_date, 14), flags.has('test_mode'))
  const history = dates.map(date => ({ date, present: 0, late: 0 }))
  const days = new Map(history.map(day => [day.date, day]))
  const tuition = tuitionSessions(db, new Set([...dates, p_date]))
  const { roster, sessions } = rosterForDate(db, tuition, p_date)
  const sessionDates = new Map(tuition.map(({ session }) => [session.id, String(session.session_date)]))
  const marks = new Map(sessions.map(({ session }) => [session.id, [] as DemoRow[]]))
  for (const mark of readTable(db, 'attendance_records')) {
    const id = String(mark.session_id)
    marks.get(id)?.push(mark)
    const day = days.get(sessionDates.get(id) ?? '')
    if (day && (mark.status === 'present' || mark.status === 'late')) day[mark.status]++
  }
  return ok({
    counts: { totalExpected: roster.length, ...dashboardCounts(roster, roster.length) },
    sessions: sessions.sort((a, b) => compare(a.course.schedule_time, b.course.schedule_time)
      || compare(a.course.name, b.course.name) || compare(a.session.id, b.session.id))
      .map(({ session, course, totalEnrolled }) => ({
        sessionId: session.id, className: course.name, scheduleTime: course.schedule_time ?? '',
        ...dashboardCounts(marks.get(session.id)!, totalEnrolled), totalEnrolled,
        closed: session.ended_at != null, notes: showNotes ? session.notes ?? null : null,
      })),
    history,
    showNotes,
  })
}

const READ_RPCS: Record<string, RpcHandler> = {
  get_staff_dashboard: staffDashboard,
  get_attendance_trends: attendanceTrends,
  get_my_classes: db => ok(
    readTable(db, 'classes')
      .filter(c => c.is_active && !c.is_study_space)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)))
      .map(c => ({ ...c, can_manage_sessions: true, can_operate_today_session: true })),
  ),
  get_session_roster: (db, a) => {
    const roster = rosterFor(db, a.p_session_id)
    return roster ? ok(roster) : fail('session not found')
  },
  get_kiosk_roster: db => {
    const sessions = []
    for (const { session, course } of kioskSessions(db, today(db)).values()) {
      const roster = rosterFor(db, session.id)
      if (!roster) return fail('session not found')
      sessions.push({
        session_id: session.id, class_name: course.name, ended_at: session.ended_at ?? null,
        roster: roster.sort((a, b) => compare(a.student_id, b.student_id)).map(r => ({
          student_id: r.student_id, full_name: r.full_name, status: r.status, marked_at: r.marked_at,
          late_reason: r.late_reason, absence_informed: r.absence_informed,
        })),
      })
    }
    return ok(sessions.sort((a, b) => compare(a.session_id, b.session_id)))
  },
  get_retrospective_session_roster: (db, a) => {
    const roster = rosterFor(db, a.session_id)
    return roster ? ok(roster) : fail('session not found')
  },
  get_study_space_roster: (db, a) => {
    const records = readTable(db, 'attendance_records').filter(r => r.session_id === a.p_session_id)
    return ok(readTable(db, 'students').filter(s => s.is_active).map(s => {
      const r = records.find(rec => rec.student_id === s.id)
      return { student_id: s.id, full_name: s.full_name, attendance_id: r?.id ?? null, status: r?.status ?? null, marked_at: r?.marked_at ?? null, avatar_url: null }
    }))
  },
  get_roster_for_date: (db, a) => {
    const { roster } = rosterForDate(db, tuitionSessions(db, new Set([a.p_date])), a.p_date)
    return ok(roster.sort((x, y) => String(x.full_name).localeCompare(String(y.full_name))))
  },
  export_student_personal_data: (db, a) => {
    const student = readTable(db, 'students').find(s => s.id === a.p_student_id)
    if (!student) return fail('student not found')
    const classes = new Set(readTable(db, 'classes').filter(c => c.is_study_space === false).map(c => c.id))
    const sessions = new Set(readTable(db, 'sessions').filter(s => classes.has(String(s.class_id))).map(s => s.id))
    const belongsToStudent = (row: DemoRow) => row.student_id === student.id && sessions.has(String(row.session_id))
    return ok({
      student,
      enrollments: readTable(db, 'enrollments').filter(e => e.student_id === student.id && classes.has(String(e.class_id))),
      attendance: readTable(db, 'attendance_records').filter(belongsToStudent),
      dismissals: readTable(db, 'dismissals').filter(belongsToStudent),
      consent: readTable(db, 'consent_records').filter(r => r.student_id === student.id),
    })
  },
  get_student_nfc_binding: (db, a) => {
    const binding = readTable(db, 'nfc_chip_bindings').find(b => b.student_id === a.p_student_id && !b.revoked_at)
    return ok(binding ? { chip_uid_suffix: binding.chip_uid_suffix, issued_at: binding.issued_at } : null)
  },
  class_punctuality: (db, a) => {
    if (!readTable(db, 'classes').some(c => c.id === a.p_class_id && c.is_study_space === false)) {
      return fail('not authorized')
    }
    const sessionIds = new Set(readTable(db, 'sessions')
      .filter(s => s.class_id === a.p_class_id && String(s.session_date) >= a.p_from && String(s.session_date) <= a.p_to)
      .map(s => s.id))
    const rows = readTable(db, 'attendance_records').filter(r => sessionIds.has(r.session_id as string))
    const present = rows.filter(r => r.status === 'present').length
    const late = rows.filter(r => r.status === 'late').length
    const absent = rows.filter(r => r.status === 'absent').length
    return ok([{ present_count: present, late_count: late, absent_count: absent, total_count: rows.length, on_time_rate: present + late ? present / (present + late) : null }])
  },
  get_parent_children: () => ok([]),
  get_parent_messages: (db, a) => ok(readTable(db, 'messages').filter(m => m.student_id === a.p_student_id)),
  get_parent_result_slips: (db, a) => ok(readTable(db, 'result_slips').filter(r => r.student_id === a.p_student_id)),
  get_parent_attendance_summary: () => ok([]),
  get_parent_attendance_history: () => ok([]),
  get_parent_dismissals: () => ok([]),
  get_web_viewer: db => {
    const profile = readTable(db, 'profiles').find(row => row.id === DEMO_USER_ID)
    if (!profile) return ok(null)
    return ok({
      id: profile.id, role: profile.role, full_name: profile.full_name ?? 'Demo',
      superadmin: false,
      enabled_flags: readTable(db, 'feature_flags').filter(f => f.enabled === true).map(f => f.key).sort(),
    })
  },
  is_superadmin: () => ok(false),
}

const RPCS: Record<string, RpcHandler> = {
  prepare_kiosk_classes: db => {
    const testMode = readTable(db, 'feature_flags').some(row => row.key === 'test_mode' && row.enabled)
    const day = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Singapore', weekday: 'long' }).format(db.now())
    const scheduled = readTable(db, 'classes').filter(c => {
      if (!c.is_active || c.is_study_space) return false
      if (testMode) return true
      const days = String(c.recurrence_rule ?? '').match(/(?:^|;)BYDAY=([^;]+)/i)?.[1].replaceAll(' ', '')
      if (days) return days.toUpperCase().split(',').includes(day.slice(0, 2).toUpperCase())
      const scheduledDay = String(c.schedule_day ?? '').trim()
      return !scheduledDay || scheduledDay.toLowerCase() === day.toLowerCase()
    })
    for (const cls of scheduled) getOrCreateSession(db, cls.id)
    return ok(scheduled.map(c => c.id).sort())
  },
  apply_kiosk_attendance: applyKioskAttendance,
  get_or_create_today_session: (db, a) => {
    if (!readTable(db, 'classes').some(c => c.id === a.p_class_id)) return fail('class not found')
    return ok(getOrCreateSession(db, a.p_class_id))
  },
  set_session_lifecycle: (db, a) => {
    const session = mutableTable(db, 'sessions').find(s => s.id === a.p_session_id)
    if (!session) return fail('session not found')
    const nowIso = new Date(db.now()).toISOString()
    if (a.p_action === 'start') session.started_at ??= nowIso
    else if (a.p_action === 'end') session.ended_at = nowIso
    else return fail('unknown action')
    change(db, 'sessions', [session])
    return ok(session)
  },
  update_session_note: (db, a) => {
    const session = mutableTable(db, 'sessions').find(s => s.id === a.p_session_id)
    if (!session) return fail('session not found')
    session.notes = a.p_notes ?? null
    change(db, 'sessions', [session])
    return ok(session)
  },
  apply_attendance_clear: (db, a) => {
    const existing = readTable(db, 'attendance_records').find(
      row => row.session_id === a.p_session_id && row.student_id === a.p_student_id,
    )
    if (a.p_check_observed && (existing?.marked_at ?? null) !== a.p_observed_marked_at) return ok(false)
    if (existing && hasDismissal(db, a.p_session_id, a.p_student_id)) {
      return fail('Undo dismissal before clearing attendance', 'TA003')
    }
    if (existing) RPCS.clear_attendance(db, a)
    return ok(true)
  },
  clear_attendance: (db, a) => {
    const table = mutableTable(db, 'attendance_records')
    const removed = table.filter(r => r.session_id === a.p_session_id && r.student_id === a.p_student_id).map(r => r.id)
    db.tables.attendance_records = table.filter(r => !removed.includes(r.id))
    change(db, 'attendance_records', [], removed)
    return ok(null)
  },
  create_student_with_consent: (db, a) => {
    const nowIso = new Date(db.now()).toISOString()
    const student: DemoRow = {
      id: newId(), full_name: a.p_full_name, school: a.p_school ?? null, year_of_study: a.p_year_of_study ?? null,
      notes: a.p_notes ?? null, date_of_birth: a.p_date_of_birth ?? null, is_active: true, avatar_url: null, created_at: nowIso,
    }
    mutableTable(db, 'students').push(student)
    const consent: DemoRow = {
      id: newId(), student_id: student.id, consent_type: 'data_collection', status: 'granted', method: 'admin_attested',
      notice_version: '1.1', granted_by: DEMO_USER_ID, parent_id: null, source_note: a.p_source_note ?? null, created_at: nowIso,
    }
    mutableTable(db, 'consent_records').push(consent)
    change(db, 'students', [student])
    change(db, 'consent_records', [consent])
    return ok(student)
  },
  import_students_with_consent: (db, { p_rows }) => {
    if (!Array.isArray(p_rows) || !p_rows.length || p_rows.length > 100) return fail('Invalid batch', '22023')
    const date = today(db)
    return ok(p_rows.map(row => {
      if (typeof row?.full_name !== 'string' || !row.full_name.trim()
        || [row.school, row.year_of_study, row.notes, row.date_of_birth].some(v => v != null && typeof v !== 'string')
        || (row.notes && NRIC_RE.test(row.notes))) return { error: 'invalid_input' }
      if (row.date_of_birth != null && !isBirthDate(row.date_of_birth, date)) return { error: 'invalid_date' }
      const { data, error } = RPCS.create_student_with_consent(db, {
        p_full_name: row.full_name, p_school: row.school, p_year_of_study: row.year_of_study,
        p_date_of_birth: row.date_of_birth, p_notes: row.notes, p_source_note: 'bulk_import',
      })
      return error ? { error: 'rejected' } : data
    }))
  },
  record_admin_consent: (db, a) => {
    const consent: DemoRow = {
      id: newId(), student_id: a.p_student_id, consent_type: a.p_consent_type, status: a.p_status, method: 'admin_attested',
      notice_version: '1.1', granted_by: DEMO_USER_ID, parent_id: null, source_note: a.p_source_note ?? null,
      created_at: new Date(db.now()).toISOString(),
    }
    mutableTable(db, 'consent_records').push(consent)
    change(db, 'consent_records', [consent])
    return ok(consent.id)
  },
  review_correction_request: (db, a) => {
    const request = mutableTable(db, 'correction_requests').find(r => r.id === a.p_request_id)
    if (!request) return fail('correction request not found')
    request.status = a.p_decision
    request.reviewed_by = DEMO_USER_ID
    request.reviewed_at = new Date(db.now()).toISOString()
    request.review_note = a.p_review_note ?? null
    change(db, 'correction_requests', [request])
    if (a.p_decision === 'applied') {
      const student = mutableTable(db, 'students').find(s => s.id === request.student_id)
      if (student && typeof request.field_name === 'string') {
        student[request.field_name] = request.requested_value
        change(db, 'students', [student])
      }
    }
    return ok(request.student_id)
  },
  anonymise_student_secure: (db, a) => {
    const student = mutableTable(db, 'students').find(s => s.id === a.p_student_id)
    if (!student) return fail('student not found')
    Object.assign(student, { full_name: 'Pseudonymised student', school: null, notes: null, date_of_birth: null, is_active: false })
    change(db, 'students', [student])
    return ok(null)
  },
  erase_student_secure: (db, a) => {
    const id = a.p_student_id
    for (const table of ['attendance_records', 'enrollments', 'consent_records', 'student_results', 'result_slips', 'messages', 'parent_student_links']) {
      const removed = (db.tables[table] ?? []).filter(r => r.student_id === id).map(r => r.id)
      if (removed.length) {
        db.tables[table] = (db.tables[table] ?? []).filter(r => r.student_id !== id)
        change(db, table, [], removed)
      }
    }
    db.tables.students = (db.tables.students ?? []).filter(s => s.id !== id)
    change(db, 'students', [], [id])
    return ok(null)
  },
  link_parent_student: (db, a) => {
    const links = mutableTable(db, 'parent_student_links')
    if (!links.some(l => l.parent_id === a.p_parent && l.student_id === a.p_student)) {
      const row: DemoRow = { id: newId(), parent_id: a.p_parent, student_id: a.p_student }
      links.push(row)
      change(db, 'parent_student_links', [row])
    }
    return ok(null)
  },
  unlink_parent_student: (db, a) => {
    const links = mutableTable(db, 'parent_student_links')
    const removed = links.filter(l => l.parent_id === a.p_parent && l.student_id === a.p_student).map(l => l.id)
    db.tables.parent_student_links = links.filter(l => !removed.includes(l.id))
    change(db, 'parent_student_links', [], removed)
    return ok(null)
  },
  pair_nfc_chip: (db, a) => {
    const uid = String(a.p_chip_uid ?? '')
    const bindings = mutableTable(db, 'nfc_chip_bindings')
    const nowIso = new Date(db.now()).toISOString()
    const revoked: DemoRow[] = []
    for (const b of bindings) {
      if (!b.revoked_at && (b.student_id === a.p_student_id || b.chip_uid === uid)) {
        b.revoked_at = nowIso
        revoked.push(b)
      }
    }
    const row: DemoRow = { id: newId(), student_id: a.p_student_id, chip_uid: uid, chip_uid_suffix: uid.slice(-4), issued_at: nowIso, revoked_at: null }
    bindings.push(row)
    change(db, 'nfc_chip_bindings', [...revoked, row])
    return ok({ chip_uid_suffix: row.chip_uid_suffix, issued_at: nowIso })
  },
  revoke_nfc_chip_for_student: (db, a) => {
    const nowIso = new Date(db.now()).toISOString()
    const revoked = mutableTable(db, 'nfc_chip_bindings').filter(b => b.student_id === a.p_student_id && !b.revoked_at)
    for (const b of revoked) b.revoked_at = nowIso
    change(db, 'nfc_chip_bindings', revoked)
    return ok(null)
  },
  send_parent_message: (db, a) => {
    const row: DemoRow = { id: newId(), sender_id: DEMO_USER_ID, recipient_id: null, student_id: a.p_student_id, subject: a.p_subject ?? null, body: a.p_body, sent_at: new Date(db.now()).toISOString(), read_at: null }
    mutableTable(db, 'messages').push(row)
    change(db, 'messages', [row])
    return ok([{ ...row, is_from_parent: true }])
  },
  consume_invite_rate_limit: () => ok(true),
  get_health_metrics: () => ok({ days: [] }),
  submit_app_events: () => ok(0),
  reserve_result_slip_upload: () => fail('File uploads are switched off in demo mode.'),
  finalize_result_slip_upload: () => fail('File uploads are switched off in demo mode.'),
  wipe_operational_data_secure: () => fail('Wiping data is switched off in demo mode.'),
}

// ── Client ─────────────────────────────────────────────────────────────────

const demoUser = {
  id: DEMO_USER_ID,
  email: DEMO_EMAIL,
  aud: 'authenticated',
  role: 'authenticated',
  app_metadata: { provider: 'demo' },
  user_metadata: { full_name: 'Demo Admin' },
  created_at: new Date(0).toISOString(),
}

const storageStub = {
  from: () => ({
    upload: async () => fail('File uploads are switched off in demo mode.'),
    download: async () => fail('Files are not available in demo mode.'),
    list: async () => ok([]),
    remove: async () => ok([]),
    createSignedUrl: async () => fail('Files are not available in demo mode.'),
    createSignedUrls: async () => ok([]),
    createSignedUploadUrl: async () => fail('File uploads are switched off in demo mode.'),
    getPublicUrl: () => ({ data: { publicUrl: '' } }),
  }),
}

export function createDemoClient(db: DemoDatabase) {
  return {
    __demo: true as const,
    from: (table: string) => new DemoQuery(db, table),
    rpc: (fn: string, args: Record<string, any> = {}, options?: { count?: string }) => {
      const run = (): DemoResult => {
        try {
          // Read results can reference table rows, so detach them before returning to callers.
          if (Object.hasOwn(READ_RPCS, fn)) return structuredClone(READ_RPCS[fn](db, args))
          if (!Object.hasOwn(RPCS, fn)) return fail(`${fn} is not available in demo mode.`)
          return transact(db, () => RPCS[fn](db, args))
        } catch (error) {
          return fail(error instanceof Error ? error.message : `${fn} failed in demo mode`)
        }
      }
      // PostgREST also applies filters, counts and page limits to set-returning RPCs.
      if (['get_roster_for_date', 'get_my_classes', 'get_session_roster'].includes(fn)) {
        const tables = {
          get roster() {
            const result = run()
            if (result.error) throw new Error(result.error.message)
            return result.data
          },
        }
        return new DemoQuery({ tables, now: db.now }, 'roster').select('*', options)
      }
      // supabase-js RPC builders are thenable and allow chained modifiers.
      const builder: any = {
        then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
        single: () => builder,
        maybeSingle: () => builder,
        select: () => builder,
        order: () => builder,
        limit: () => builder,
        eq: () => builder,
        abortSignal: () => builder,
        returns: () => builder,
        throwOnError: () => builder,
      }
      return builder
    },
    auth: {
      getUser: async () => ({ data: { user: demoUser }, error: null }),
      getClaims: async () => ({ data: { claims: { sub: DEMO_USER_ID, email: DEMO_EMAIL, role: 'authenticated' } }, error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
      signOut: async () => ({ error: null }),
      signInWithPassword: async () => ({ data: { user: demoUser, session: null }, error: null }),
      setSession: async () => ({ data: { user: demoUser, session: null }, error: null }),
      updateUser: async () => ({ data: { user: demoUser }, error: { message: 'Not available in demo mode.' } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      admin: {
        inviteUserByEmail: async (email: string, options?: { data?: Record<string, unknown> }) => {
          const user = { id: newId(), email }
          const profile: DemoRow = {
            id: user.id,
            full_name: String(options?.data?.full_name ?? email.split('@')[0]),
            role: String(options?.data?.role ?? 'tutor'),
            phone: null,
            created_at: new Date(db.now()).toISOString(),
          }
          return transact(db, () => {
            mutableTable(db, 'profiles').push(profile)
            change(db, 'profiles', [profile])
            return ok({ user })
          })
        },
        deleteUser: async (userId: string) => {
          return transact(db, () => {
            db.tables.profiles = (db.tables.profiles ?? []).filter(p => p.id !== userId)
            change(db, 'profiles', [], [userId])
            return ok({ user: { id: userId } })
          })
        },
      },
    },
    storage: storageStub,
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }),
    removeChannel: async () => 'ok',
  }
}

export type DemoClient = ReturnType<typeof createDemoClient>

/** Today's date helper exported for tests. */
export const demoToday = today
export { STUDY_SPACE_CLASS_ID }
