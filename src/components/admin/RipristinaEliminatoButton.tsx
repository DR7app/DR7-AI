import { useState } from 'react'
import toast from 'react-hot-toast'
import { authFetch } from '../../utils/authFetch'
import { logAdminAction } from '../../utils/logAdminAction'

// 26/12/2026 (direzione): "Ripristina" per qualunque elemento eliminato
// (fattura, preventivo, cauzione, promozione...). La copia sta nel cestino.
export default function RipristinaEliminatoButton({ cestinoId, etichetta, tipo, onFatto }: {
  cestinoId: string
  etichetta?: string
  tipo?: string
  onFatto?: () => void
}) {
  const [inCorso, setInCorso] = useState(false)
  const [fatto, setFatto] = useState(false)

  const ripristina = async () => {
    setInCorso(true)
    try {
      const res = await authFetch('/.netlify/functions/restore-deleted', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cestinoId }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Ripristino non riuscito')
      setFatto(true)
      logAdminAction('ripristino', j.tipo || tipo || 'elemento', undefined, { tabella: j.tipo || tipo, etichetta: etichetta || null, cestino_id: cestinoId, ripristinati: j.ripristinati })
      const altri = (j.ripristinati || 1) - 1
      toast.success('Ripristinato' + (altri > 0 ? ` (con ${altri} elemento/i collegato/i)` : ''))
      if (Array.isArray(j.nonRipristinati) && j.nonRipristinati.length > 0) {
        toast.error(`${j.nonRipristinati.length} elemento/i collegato/i non rimesso/i`)
      }
      onFatto?.()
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
        if (window.confirm(`Ripristinare${etichetta ? ` "${etichetta}"` : ' questo elemento'}? Torna com'era prima dell'eliminazione.`)) ripristina()
      }}
      className="mt-1 px-2.5 py-1 text-xs rounded-full border border-dr7-gold/50 text-dr7-gold hover:bg-dr7-gold/10 disabled:opacity-50"
    >
      {inCorso ? 'Ripristino...' : 'Ripristina'}
    </button>
  )
}
