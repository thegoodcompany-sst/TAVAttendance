import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url)
const root = dirname(dirname(script))

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next', '__tests__'].includes(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* sources(path)
    else if (entry.isFile() && /\.tsx?$/.test(path) && !/\.(?:spec|test|d)\.tsx?$/.test(path)) yield path
  }
}

const filters = new Set([
  'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains',
  'containedBy', 'overlaps', 'not', 'filter', 'textSearch', 'order',
])

function literal(token) {
  if (/^['"`]/.test(token) && !token.includes('${')) return token.slice(1, -1)
}

// The drift jobs run without web dependencies. Link only adjacent method calls
// and balance their arguments so nested calls cannot change the outer table.
function queryChains(source) {
  const tokens = source.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|[\w$]+|\S/g)
    ?.filter(token => !token.startsWith('//') && !token.startsWith('/*')) ?? []
  const stack = []
  const ends = new Map()
  const chains = []
  for (const [i, token] of tokens.entries()) {
    if (token === '(') stack.push(i)
    if (token !== ')') continue
    const start = stack.pop()
    if (tokens[start - 2] !== '.') continue
    const method = tokens[start - 1]
    if (method === 'from' && ['storage', 'Array', 'Buffer'].includes(tokens[start - 3])) continue
    const chain = ends.get(start - 3) ?? []
    ends.set(i, chain)
    if (!['from', 'rpc', 'select'].includes(method) && !filters.has(method)) continue
    const value = [',', ')'].includes(tokens[start + 2]) ? literal(tokens[start + 1]) : undefined
    if (!chain.length) chains.push(chain)
    const options = method === 'order' ? tokens.slice(start + 3, i) : []
    chain.push({ method, value, options })
  }
  return chains
}

function filterPath({ method, value, options }) {
  if (!filters.has(method) || !value || !/^[\w.]+$/.test(value)) return
  if (!options.length) return value
  // Dynamic order options may refer to an embedded resource.
  if (options[0] !== '{' || options.join('').includes('...')) return
  const index = options.findIndex(token => ['foreignTable', 'referencedTable'].includes(literal(token) ?? token))
  if (index < 0) return value
  const path = literal(options[index + 2])
  if (path) return `${path}.${value}`
}

function joinHints(keys, parent, target) {
  const hints = new Set()
  for (const key of keys) {
    if ((key.from === parent && key.to === target) || (key.from === target && key.to === parent)) {
      hints.add(key.name)
      if (key.column) hints.add(key.column)
    }
    // PostgREST also embeds through a junction whose PK includes both FKs.
    if (key.inPrimaryKey && key.to === parent && keys.some(other =>
      other !== key && other.inPrimaryKey && other.from === key.from && other.to === target
    )) hints.add(key.from)
  }
  return hints
}

export function checkSchema(schema, directory = join(root, 'web')) {
  const columns = new Map(Object.entries(schema.columns ?? {}).map(([table, names]) => [table, new Set(names)]))
  // RPCs and detached builders may return any of the projected fields.
  const fields = new Set([...Object.values(schema.columns ?? {}).flat(), ...(schema.outputs ?? [])])
  const routines = new Set(schema.routines)
  const views = new Set(schema.views)
  const keys = schema.foreignKeys ?? []
  const hints = new Set(keys.flatMap(key => [key.name, key.column, key.from]))
  const failures = new Set()

  for (const file of sources(directory)) {
    function fail(label, name, context = '') {
      failures.add(`${relative(root, file)}: unknown ${label} "${name}"${context}`)
    }

    function column(table, name) {
      if (!(columns.get(table) ?? fields).has(name)) fail('column', name, table ? ` on ${table}` : '')
    }

    function relation(parent, name, qualifiers) {
      const target = columns.has(name) ? name : keys.find(key =>
        key.from === parent && (key.column === name || key.name === name)
      )?.to
      // View and computed relationships need not have their own FK.
      const verifyJoin = parent && target && !views.has(parent) && !views.has(target) && !routines.has(name)
      const allowed = verifyJoin ? joinHints(keys, parent, target) : hints
      if (!target && !routines.has(name) && (parent || !fields.has(name))) fail('relation', name)
      if (verifyJoin && !allowed.size) fail('relation', name, ` from ${parent}`)
      for (const hint of qualifiers) {
        if (hint !== 'inner' && hint !== 'left' && !allowed.has(hint)) fail('join hint', hint, ` for ${name}`)
      }
      return target
    }

    function project(list, tables) {
      const projection = list?.replace(/\s/g, '')
        .replace(/::\w+|->>?\w+|\.(?:sum|avg|min|max|count)\(\)/g, '')
        .replace(/\bcount\(\)/g, 'count')
      if (!projection || !/^[\w,:!().*]+$/.test(projection)) return false

      const path = []
      for (const token of projection.match(/[^,()]+\(?|\)/g) ?? []) {
        if (token === ')') {
          path.pop()
          continue
        }
        if (token === '*') continue
        const [, alias, name, qualifiers, embed] = token.match(/^(?:\.\.\.)?(?:(\w+):)?(\w+)((?:!\w+)*)(\()?$/) ?? []
        if (!name) return false
        const parent = tables.get(path.join('.'))
        if (embed) {
          path.push(alias ?? name)
          tables.set(path.join('.'), relation(parent, name, qualifiers.split('!').slice(1)))
        } else if (name !== 'count') {
          column(parent, name)
        }
      }
      return true
    }

    for (const chain of queryChains(readFileSync(file, 'utf8'))) {
      const [first] = chain
      const tables = new Map()
      if (first.method === 'from' && first.value) {
        if (columns.has(first.value)) tables.set('', first.value)
        else fail('table/view', first.value)
      }
      if (first.method === 'rpc' && first.value && !routines.has(first.value)) fail('function', first.value)

      const projected = project(chain.find(call => call.method === 'select')?.value, tables)
      for (const call of chain) {
        const reference = filterPath(call)
        if (!reference) continue
        if ((call.method === 'is' || call.method === 'not') && tables.has(reference)) continue
        const parts = reference.split('.')
        const name = parts.pop()
        const path = parts.join('.')
        if (path && projected && !tables.has(path)) fail('embedded path', path)
        else column(tables.get(path), name)
      }
    }
  }
  return [...failures]
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const input = process.argv[2]
  if (!input) {
    console.error('Usage: node scripts/check-web-schema.mjs <schema.json>')
    process.exit(2)
  }
  const failures = checkSchema(JSON.parse(readFileSync(input, 'utf8')))
  if (failures.length) {
    console.error('Web query references do not match the supplied schema.')
    for (const failure of failures) console.error('  ' + failure)
    process.exitCode = 1
  } else {
    console.log('Literal web query references match the supplied schema.')
  }
}
