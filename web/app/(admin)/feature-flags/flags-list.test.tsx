import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { FlagsList } from './flags-list'

vi.mock('@/app/actions/feature-flags', () => ({ setFeatureFlag: vi.fn() }))
const action = vi.hoisted(() => vi.fn(() => ({ pending: false, error: null as string | null })))
vi.mock('@/components/use-action-feedback', () => ({ useActionFeedback: action }))

const flag = {
  key: 'nfc_sign_in', enabled: false, description: 'Tap a card.', updated_at: '2026-12-01T00:00:00Z',
}

it('distinguishes both sign-in methods and associates each switch with its own details', () => {
  const html = renderToStaticMarkup(
    <FlagsList flags={[flag, { ...flag, key: 'qr_sign_in', enabled: true, description: null }]} />,
  )
  const [nfc, qr] = html.split('</li>')
  expect(nfc).toContain('aria-label="NFC card sign-in at the arrival station"')
  expect(nfc).toContain('aria-checked="false"')
  expect(nfc).toMatch(/aria-describedby="([^"]+)".*id="\1"[^>]*>Tap a card\./)
  expect(qr).toContain('aria-label="QR code sign-in at the kiosk"')
  expect(qr).toContain('aria-checked="true"')
  expect(qr).not.toContain('aria-describedby')
})

it('associates an alert with the affected switch alongside its description', () => {
  action.mockReturnValueOnce({ pending: false, error: 'Reload to check the current setting.' })
  const html = renderToStaticMarkup(<FlagsList flags={[flag]} />)
  expect(html).toMatch(/aria-describedby="(\S+) (\S+)".*id="\1".*id="\2" role="alert"/)
  expect(html).toContain('Reload to check the current setting.')
})

it('announces a pending save without claiming that the stored value has changed', () => {
  action.mockReturnValueOnce({ pending: true, error: null })
  const html = renderToStaticMarkup(<FlagsList flags={[flag]} />)
  expect(html).toMatch(/role="status".*NFC card sign-in at the arrival station .*Saving…/)
  expect(html).toContain('aria-checked="false"')
  expect(html).toContain('disabled=""')
})
