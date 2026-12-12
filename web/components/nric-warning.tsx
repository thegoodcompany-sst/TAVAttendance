import { AlertTriangle } from 'lucide-react'

export function NricWarning() {
  return (
    <p id="nric-warning" className="mt-2 flex items-start gap-2 text-sm text-amber-900">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
      Do not enter NRIC/FIN numbers or other sensitive identifiers.
    </p>
  )
}
