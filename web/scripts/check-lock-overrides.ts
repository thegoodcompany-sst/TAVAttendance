import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// This script runs in Bun. The app's TypeScript config only includes Node types.
declare const Bun: {
  main: string
  JSONC: { parse(text: string): unknown }
  semver: { satisfies(version: string, range: string): boolean }
}

function readObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Expected an object for ${label}.`)
  }
  return Object.fromEntries(Object.entries(value))
}

function readStrings(value: unknown, label: string): Map<string, string> {
  const strings = new Map<string, string>()
  for (const [name, text] of Object.entries(readObject(value, label))) {
    if (typeof text !== 'string' || !text.trim()) throw new Error(`Expected a non-empty string for ${label}.${name}.`)
    strings.set(name, text)
  }
  return strings
}

export function findOverrideProblems(lock: unknown, pkg: unknown, exceptions: unknown): string[] {
  const manifest = readObject(pkg, 'package.json')
  const overrides = readStrings(manifest.overrides ?? {}, 'overrides')
  const reasons = readStrings(exceptions, 'lock-override-exceptions.json')
  const entries = Object.entries(readObject(readObject(lock, 'bun.lock').packages, 'bun.lock packages'))
  const packages = new Map(entries.map(([key, entry]) => {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') throw new Error(`Invalid lock entry for ${key}.`)
    const path = key.match(/@[^/]+\/[^/]+|[^/]+/g) ?? []
    const version = entry[0].slice(entry[0].lastIndexOf('@') + 1)
    return [key, { path, version, metadata: readObject(entry[2], key) }]
  }))
  const problems: string[] = []
  const mismatches = new Set<string>()

  for (const [key, { path, version }] of packages) {
    const name = path.at(-1) ?? key
    const range = overrides.get(name)
    if (range && !Bun.semver.satisfies(version, range)) {
      problems.push(`${key} resolves ${name}@${version}, but the ${name} override requires ${range}. Remove the override or bump it, then refresh bun.lock to match.`)
    }
  }

  function checkDependencies(dependent: string, path: string[], metadata: Record<string, unknown>) {
    const dependencies = readStrings(metadata.dependencies ?? {}, `${dependent} dependencies`)
    for (const [name, range] of readStrings(metadata.optionalDependencies ?? {}, `${dependent} optionalDependencies`)) {
      dependencies.set(name, range)
    }
    for (const [name, range] of dependencies) {
      if (!overrides.has(name)) continue
      for (let depth = path.length; depth >= 0; depth--) {
        const key = [...path.slice(0, depth), name].join('/')
        const resolved = packages.get(key)
        if (!resolved) continue
        if (!Bun.semver.satisfies(resolved.version, range)) {
          mismatches.add(name)
          if (!reasons.has(name)) {
            problems.push(`${dependent} wants ${name}@${range}, but resolves ${name}@${resolved.version} at ${key}. Remove the override, bump it, or add a reasoned exception in scripts/lock-override-exceptions.json.`)
          }
        }
        break
      }
    }
  }

  checkDependencies('package.json', [], manifest)
  for (const [key, { path, metadata }] of packages) checkDependencies(key, path, metadata)

  for (const name of reasons.keys()) {
    if (!mismatches.has(name)) {
      const reason = overrides.has(name) ? 'no dependent range mismatch' : 'no override'
      problems.push(`Stale exception for ${name}: ${reason}. Remove it from scripts/lock-override-exceptions.json.`)
    }
  }
  return problems
}

if (Bun.main === fileURLToPath(import.meta.url)) {
  const [lockPath, pkgPath] = process.argv.slice(2)
  const read = (path: string | URL) => readFileSync(path, 'utf8')
  const problems = findOverrideProblems(
    Bun.JSONC.parse(read(lockPath ?? new URL('../bun.lock', import.meta.url))),
    JSON.parse(read(pkgPath ?? new URL('../package.json', import.meta.url))),
    JSON.parse(read(new URL('lock-override-exceptions.json', import.meta.url))),
  )
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exitCode = 1
  } else {
    console.info('Lockfile overrides passed.')
  }
}
