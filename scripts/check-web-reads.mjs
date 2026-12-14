#!/usr/bin/env node
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../web/', import.meta.url))
const ts = createRequire(join(root, 'package.json'))('typescript')
const baselinePath = new URL('./web-reads-baseline.json', import.meta.url)
const fix = 'Use fetchCursorPages/fetchRangePages from web/lib/queries/pagination.ts with .limit/.range, add .limit(n), or document a proven bound with // bounded: reason.'

function method(call) {
  if (!ts.isCallExpression(call)) return
  const target = call.expression
  if (ts.isPropertyAccessExpression(target)) return target.name.text
  if (ts.isElementAccessExpression(target) && ts.isStringLiteralLike(target.argumentExpression)) {
    return target.argumentExpression.text
  }
}

function chain(start) {
  const calls = []
  let end = start
  for (;;) {
    const parent = end.parent
    if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isNonNullExpression(parent)) {
      end = parent
    } else if (ts.isAccessExpression(parent) && parent.expression === end &&
               ts.isCallExpression(parent.parent) && parent.parent.expression === parent) {
      end = parent.parent
      calls.push(end)
    } else return { calls, end }
  }
}

function bound(call) {
  const name = method(call)
  if (name === 'single' || name === 'maybeSingle') return true
  // A second/third options argument can limit an embedded relation only.
  const args = call.arguments
  if (name === 'limit') return args.length === 1 && (!ts.isNumericLiteral(args[0]) || Number(args[0].text) <= 1000)
  if (name === 'range') return args.length === 2 &&
    (!args.every(ts.isNumericLiteral) || Number(args[1].text) - Number(args[0].text) < 1000)
  if (name !== 'select') return false
  const options = call.arguments[1]
  return options && ts.isObjectLiteralExpression(options) &&
    options.properties.every(p => ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name)) &&
    options.properties.findLast(p => p.name.text === 'head')?.initializer.kind === ts.SyntaxKind.TrueKeyword
}

function assignedTo(end) {
  const p = end.parent
  if (ts.isVariableDeclaration(p) && p.initializer === end) return p.name
  if (ts.isBinaryExpression(p) && p.right === end && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) return p.left
}

function owner(node) {
  const fn = ts.findAncestor(node, ts.isFunctionLike)
  if (!fn) return '<module>'
  if (fn.name) return fn.name.getText()
  const enclosing = ts.findAncestor(fn.parent, p => ts.isVariableDeclaration(p) || ts.isFunctionLike(p))
  return enclosing?.name?.getText() ?? '<anonymous>'
}

export function unboundedReads(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  // Resolve local bindings (including shadowed builders) without loading Next or following imports.
  const options = { noLib: true, noResolve: true, types: [], allowJs: true, jsx: ts.JsxEmit.Preserve }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = path => path === file ? source : undefined
  host.resolveModuleNames = names => names.map(() => undefined)
  const checker = ts.createProgram([file], options, host).getTypeChecker()
  const symbol = node => checker.getSymbolAtLocation(node)
  const identifiers = []
  const froms = []
  function visit(node) {
    if (ts.isIdentifier(node)) identifiers.push(node)
    if (method(node) === 'from') froms.push(node)
    ts.forEachChild(node, visit)
  }
  visit(source)

  function uses(binding) {
    return identifiers.filter(ref => ref.pos > binding.pos && ref.text === binding.text && symbol(ref) === symbol(binding) &&
      !(ts.isBinaryExpression(ref.parent) && ref.parent.left === ref &&
        ref.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken))
  }

  function bounded(start) {
    const { calls, end } = chain(start)
    if ([start, ...calls].some(bound)) return true
    const binding = assignedTo(end)
    if (!binding || !ts.isIdentifier(binding)) return false
    let found = false
    for (const ref of uses(binding)) {
      const next = chain(ref)
      const target = assignedTo(next.end)
      const self = target && symbol(target) === symbol(binding)
      const statement = self ? target.parent.parent : next.end.parent
      // Only unconditional mutations in the declaring block bind later uses.
      if (next.calls.some(bound) && ts.isExpressionStatement(statement) &&
          statement.parent === ts.findAncestor(binding, ts.isStatement)?.parent) return true
      if (self) continue
      if (!bounded(ref)) return false
      found = true
    }
    return found
  }

  const lines = text.split(/\r?\n/)
  const findings = []
  const marked = new Set()
  function inspect(start, table) {
    const { calls, end } = chain(start)
    const first = calls[0]
    if (!first) {
      const binding = assignedTo(end)
      if (binding && ts.isIdentifier(binding)) {
        for (const ref of uses(binding)) inspect(ref, table)
      }
    } else if (method(first) === 'select' && !bounded(first)) {
      const { line } = source.getLineAndCharacterOfPosition(start.getStart())
      if (!marked.has(line) && /^\s*\/\/\s*bounded:\s*\S/.test(lines[line - 1])) {
        marked.add(line)
        return
      }
      findings.push({ key: `web/${file} ${owner(first)} ${table}`, line: line + 1 })
    }
  }
  for (const from of froms) inspect(from, from.arguments[0]?.getText() ?? '?')
  return findings
}

export function violations(findings, baseline, previous = baseline) {
  const remaining = new Set(baseline)
  const failures = []
  for (const key of remaining) {
    if (!previous.includes(key)) failures.push(`Baseline cannot grow: ${key}`)
  }
  for (const { key, line } of findings) {
    if (!remaining.delete(key)) failures.push(`${key} (line ${line}): unbounded read`)
  }
  if (failures.length) failures.push(fix)
  for (const key of remaining) failures.push(`Remove resolved entry from scripts/web-reads-baseline.json: ${key}`)
  return failures
}

function* files(dir = '') {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!['node_modules', '.next', 'out', 'build', 'coverage'].includes(entry.name)) yield* files(path)
    } else if (/\.[cm]?[jt]sx?$/.test(path) && !/\.(test|spec|d)\.[cm]?[jt]sx?$/.test(path)) yield path
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
  const findings = []
  for (const file of files()) {
    const text = readFileSync(join(root, file), 'utf8')
    if (text.includes('select')) findings.push(...unboundedReads(file, text))
  }
  const previous = JSON.parse(process.env.WEB_READS_BASELINE ?? 'null')
  const failures = violations(findings, baseline, previous ?? baseline)
  if (failures.length) {
    console.error(failures.join('\n'))
    process.exitCode = 1
  } else console.log(`Web reads passed: no new unbounded selects (${findings.length} baseline entries).`)
}
