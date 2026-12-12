type ReadPage<T> = (after?: string) => PromiseLike<{
  data: T[] | null
  error: { message: string } | null
  count?: number | null
}>

// A short page may be a server cap. Count is the remaining rows after the cursor.
async function* pages<T>(source: string, read: ReadPage<T>, key: (row: T) => string) {
  let after: string | undefined
  for (;;) {
    const { data, error, count } = await read(after)
    if (error) throw new Error(`${source}: ${error.message}`)
    if (!Array.isArray(data) || (count != null && (
      !Number.isSafeInteger(count) || count < data.length || (count > 0 && !data.length)
    ))) {
      throw new Error(`${source}: invalid page`)
    }
    if (!data.length) return
    const next = key(data[data.length - 1])
    if (!next || (after !== undefined && next <= after)) throw new Error(`${source}: invalid cursor`)
    yield data
    if (data.length === count) return
    after = next
  }
}

export function pagesById<T extends { id: string }>(source: string, read: ReadPage<T>) {
  return pages(source, read, row => row.id)
}

export async function collectByKey<T>(source: string, read: ReadPage<T>, key: (row: T) => string) {
  const rows: T[] = []
  for await (const page of pages(source, read, key)) rows.push(...page)
  return rows
}

export function collectById<T extends { id: string }>(source: string, read: ReadPage<T>) {
  return collectByKey(source, read, row => row.id)
}

// Views and RPCs without a single key must supply a deterministic order and exact total.
export async function collectRanges<T>(source: string, read: (offset: number) => PromiseLike<{
  data: T[] | null
  error: { message: string } | null
  count: number | null
}>) {
  const rows: T[] = []
  let total: number | undefined
  for (;;) {
    const { data, error, count } = await read(rows.length)
    if (error) throw new Error(`${source}: ${error.message}`)
    if (!Array.isArray(data) || count === null || !Number.isSafeInteger(count)) {
      throw new Error(`${source}: invalid page`)
    }
    total ??= count
    if (count !== total || rows.length + data.length > total || (!data.length && total > 0)) {
      throw new Error(`${source}: incomplete or changed result`)
    }
    rows.push(...data)
    if (rows.length === total) return rows
  }
}
