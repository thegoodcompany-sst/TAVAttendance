import { expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { TrendChart } from './trend-chart'

it('shows unmarked weeks as gaps, distinct from 0% weeks, across the new year', () => {
  const html = renderToStaticMarkup(<TrendChart weekly={[
    { weekStart: '2026-12-21', attendancePct: 0, totalRecords: 2 },
    { weekStart: '2027-01-04', attendancePct: 75, totalRecords: 4 },
  ]} />)
  expect(html).toMatch(/21 Dec 2026.*>0%<.*28 Dec 2026.*>—<.*4 Jan 2027.*>75%</)
  expect(html).toContain('aria-valuetext="Week of 4 Jan 2027, 75% attended, 4 records"')
  expect(html).toContain('max="2"')
})

it('renders 14 daily event and error counts in the initial HTML', () => {
  const daily = Array.from({ length: 14 }, (_, index) => ({
    date: `2026-12-${index + 10}`, events: index, errors: index === 13 ? 1 : 0,
  }))
  const html = renderToStaticMarkup(<TrendChart daily={daily} />)
  expect(html.match(/scope="row"/g)).toHaveLength(14)
  expect(html).toContain('aria-valuetext="23 Dec 2026, 13 events, 1 error"')
  expect(html).toContain('10 Dec 2026')
})

it('shows a single week without a misleading line or a disabled slider', () => {
  const html = renderToStaticMarkup(<TrendChart weekly={[
    { weekStart: '2026-12-28', attendancePct: 100, totalRecords: 1 },
  ]} />)
  expect(html).toContain('100% attended')
  expect(html).toContain('1 record')
  expect(html).not.toContain('<input')
})
