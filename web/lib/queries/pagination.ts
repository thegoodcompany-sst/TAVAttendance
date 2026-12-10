/**
 * PostgREST caps every response at `max_rows` (1,000 by default) and does not
 * report the truncation, so one unbounded request silently drops the tail of a
 * list. Every read that can outgrow the cap therefore pages until a page comes
 * back empty — not until a page comes back short, because a hosted cap may be
 * smaller than the page we ask for.
 */

export const PAGE_SIZE = 1000

type PageResult<T> = {
  data: T[] | null
  error: { message: string } | null
}

/**
 * Keyset paging over an ascending unique column (usually `id`), so rows
 * inserted or removed between requests cannot shift a later page.
 */
export async function fetchCursorPages<T>(
  context: string,
  keyOf: (row: T) => string,
  fetchPage: (after: string | undefined) => PromiseLike<PageResult<T>>,
): Promise<T[]> {
  const rows: T[] = []
  for (;;) {
    const { data, error } = await fetchPage(rows.length > 0 ? keyOf(rows[rows.length - 1]) : undefined)
    if (error) throw new Error(`${context}: ${error.message}`)
    if (!data?.length) return rows
    rows.push(...data)
  }
}

/**
 * Offset paging for projections with no unique column (aggregated views). The
 * caller must pass a deterministic, unique multi-column `.order()` so pages do
 * not overlap or skip under concurrent changes.
 */
export async function fetchRangePages<T>(
  context: string,
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
): Promise<T[]> {
  const rows: T[] = []
  for (;;) {
    const { data, error } = await fetchPage(rows.length, rows.length + PAGE_SIZE - 1)
    if (error) throw new Error(`${context}: ${error.message}`)
    if (!data?.length) return rows
    rows.push(...data)
  }
}
