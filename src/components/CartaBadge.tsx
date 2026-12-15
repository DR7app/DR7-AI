import { useEffect, useState } from 'react'
import { osservaCarta, type CartaCliente } from '../utils/carteClienti'

/** Disegno della carta: verde = tokenizzata, arancione = salvata ma non addebitabile. */
export function IconaCarta({ carta, className = '' }: { carta: CartaCliente; className?: string }) {
  const titolo = carta.addebitabile
    ? `Carta tokenizzata${carta.etichetta ? `: ${carta.etichetta}` : ''}`
    : `Carta salvata ma non addebitabile${carta.etichetta ? `: ${carta.etichetta}` : ''}`
  return (
    <span
      role="img"
      aria-label={titolo}
      title={titolo}
      className={`inline-flex items-center rounded border px-1 py-0.5 ${carta.addebitabile
        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300'
        : 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300'} ${className}`}
    >
      <svg className="w-4 h-3" viewBox="0 0 24 18" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <rect x="1.5" y="1.5" width="21" height="15" rx="2.5" />
        <path d="M1.5 6.5h21" strokeWidth={3} />
        <path d="M5 12.5h5" strokeLinecap="round" />
      </svg>
    </span>
  )
}

/** Niente carta = niente icona. */
export default function CartaBadge({ clienteId, className = '' }: { clienteId: string | null; className?: string }) {
  const [carta, setCarta] = useState<CartaCliente | null>(null)
  useEffect(() => {
    if (!clienteId) { setCarta(null); return }
    const { attuale, stop } = osservaCarta(clienteId, setCarta)
    setCarta(attuale)
    return stop
  }, [clienteId])
  return carta ? <IconaCarta carta={carta} className={className} /> : null
}
