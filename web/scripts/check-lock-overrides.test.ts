import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { findOverrideProblems } from './check-lock-overrides'

test('reports both PostCSS ranges that the override undercuts', () => {
  const lock = { packages: {
    '@tailwindcss/postcss': ['@tailwindcss/postcss@4.3.5', '', { dependencies: { postcss: '^8.5.25' } }],
    next: ['next@16.5.0', '', { dependencies: { postcss: '8.5.23' } }],
    postcss: ['postcss@8.5.21', '', {}],
  } }

  const problems = findOverrideProblems(lock, { overrides: { postcss: '^8.5.10' } }, {})
  assert.equal(problems.length, 2)
  assert.match(problems.join('\n'), /@tailwindcss\/postcss wants postcss@\^8\.5\.25, but resolves postcss@8\.5\.21/)
  assert.match(problems.join('\n'), /next wants postcss@8\.5\.23, but resolves postcss@8\.5\.21/)
})

test('checks optional dependencies at the nearest ancestor, with scoped keys', () => {
  const lock = { packages: {
    'tool/@scope/consumer': ['@scope/consumer@1.0.0', '', { optionalDependencies: { sharp: '^0.35.6' } }],
    'tool/sharp': ['sharp@0.35.5', '', {}],
    sharp: ['sharp@0.35.6', '', {}],
  } }
  const pkg = { overrides: { sharp: '^0.35.5' } }

  const problems = findOverrideProblems(lock, pkg, {})
  assert.equal(problems.length, 1)
  assert.match(problems[0], /tool\/@scope\/consumer wants sharp@\^0\.35\.6, but resolves sharp@0\.35\.5 at tool\/sharp/)

  const withNestedSharp = { packages: {
    ...lock.packages,
    'tool/@scope/consumer/sharp': ['sharp@0.35.6', '', {}],
  } }
  assert.deepEqual(findOverrideProblems(withNestedSharp, pkg, {}), [])
})

test('catches Vite drift even when both override records agree', () => {
  const overrides = { vite: '8.1.7' }
  const lock = { overrides, packages: {
    vite: ['vite@8.1.7', '', {}],
    'vitest/vite': ['vite@8.1.6', '', {}],
  } }

  const problems = findOverrideProblems(lock, { overrides }, {})
  assert.equal(problems.length, 1)
  assert.match(problems[0], /vitest\/vite resolves vite@8\.1\.6, but the vite override requires 8\.1\.7/)
})

test('exceptions waive dependent ranges only and must still apply', () => {
  const packages = {
    eslint: ['eslint@9.39.5', '', { dependencies: { minimatch: '^3.1.5' } }],
    minimatch: ['minimatch@10.2.5', '', {}],
  }
  const exceptions = { minimatch: 'Fixture: accept the major version jump.' }
  assert.deepEqual(findOverrideProblems({ packages }, { overrides: { minimatch: '10.2.5' } }, exceptions), [])

  const drift = findOverrideProblems({ packages }, { overrides: { minimatch: '10.2.6' } }, exceptions)
  assert.equal(drift.length, 1)
  assert.match(drift[0], /minimatch resolves minimatch@10\.2\.5, but the minimatch override requires 10\.2\.6/)

  const removed = findOverrideProblems({ packages }, {}, exceptions)
  assert.equal(removed.length, 1)
  assert.match(removed[0], /Stale exception for minimatch: no override/)

  const compatible = findOverrideProblems({ packages: { minimatch: packages.minimatch } },
    { overrides: { minimatch: '10.2.5' } }, exceptions)
  assert.equal(compatible.length, 1)
  assert.match(compatible[0], /Stale exception for minimatch: no dependent range mismatch/)
})

test('the checked-in web lockfile passes the CLI', () => {
  const script = fileURLToPath(new URL('check-lock-overrides.ts', import.meta.url))
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'Lockfile overrides passed.')
})
