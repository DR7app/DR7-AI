import { useState } from 'react'
import toast from 'react-hot-toast'
import { authFetch } from '../../utils/authFetch'
import { logAdminAction } from '../../utils/logAdminAction'

// 25/12/2026 (direzione): "Ripristina" nello storico attivita' per un cliente
// eliminato per errore. Rimette la scheda dalla copia salvata al momento
// dell'eliminazione (stesso id: prenotazioni, wallet e cauzioni tornano sue).
export default function RipristinaClienteButton({ customerId, etichetta }: {
  customerId: string
  etichetta?: string
}) {
  const [inCorso, setInCorso] = useState(false)
  const [fatto, setFatto] = useState(false)

  const ripristina = async () => {
    setInCorso(true)
    try {
      const res = await authFetch('/.netlify/functions/restore-customer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Ripristino non riuscito')
      setFatto(true)
      logAdminAction('restore_customer', 'customer', customerId, { customer: etichetta || null, cauzioni: j.cauzioni })
      toast.success('Cliente ripristinato' + (j.cauzioni ? `, ${j.cauzioni} cauzione/i ricollegata/e` : ''))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setInCorso(false)
    }
  }

  if (fatto) return <span className="text-xs text-green-500">Ripristinato</span>
  return (
    <button
      type="button"
      disabled={inCorso}
      onClick={(e) => {
        e.stopPropagation()
        if (window.confirm(`Ripristinare il cliente${etichetta ? ` ${etichetta}` : ''}? Torna com'era prima dell'eliminazione.`)) ripristina()
      }}
      className="mt-1 px-2.5 py-1 text-xs rounded-full border border-dr7-gold/50 text-dr7-gold hover:bg-dr7-gold/10 disabled:opacity-50"
    >
      {inCorso ? 'Ripristino...' : 'Ripristina'}
    </button>
  )
}
