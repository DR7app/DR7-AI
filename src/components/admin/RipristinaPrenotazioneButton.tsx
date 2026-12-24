import { useState } from 'react'
import toast from 'react-hot-toast'
import { authFetch } from '../../utils/authFetch'
import { logAdminAction } from '../../utils/logAdminAction'

// 24/12/2026 (direzione): "Ripristina" nello storico attivita'. Annulla
// l'eliminazione di una prenotazione: stato di prima + cauzioni tolte.
export default function RipristinaPrenotazioneButton({ bookingId, etichetta, onFatto }: {
  bookingId: string
  etichetta?: string
  onFatto?: () => void
}) {
  const [inCorso, setInCorso] = useState(false)
  const [fatto, setFatto] = useState(false)

  const ripristina = async (force = false) => {
    setInCorso(true)
    try {
      const res = await authFetch('/.netlify/functions/restore-booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId, force }),
      })
      const j = await res.json().catch(() => ({}))
      if (res.status === 409 && Array.isArray(j.conflitti)) {
        const elenco = j.conflitti.map((c: { customer_name?: string; pickup_date?: string; dropoff_date?: string }) =>
          `- ${c.customer_name || 'Cliente'}: ${new Date(c.pickup_date || '').toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' })} - ${new Date(c.dropoff_date || '').toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' })}`).join('\n')
        if (window.confirm(`Il veicolo e' gia' prenotato in quelle date:\n${elenco}\n\nRipristinare lo stesso? Le due prenotazioni si sovrapporranno.`)) {
          setInCorso(false)
          return ripristina(true)
        }
        return
      }
      if (!res.ok) throw new Error(j.error || 'Ripristino non riuscito')
      setFatto(true)
      logAdminAction('restore_booking', 'booking', bookingId, { stato: j.stato, cauzioni_ripristinate: j.cauzioniRipristinate, forzato: force })
      toast.success(
        `Prenotazione ripristinata (${j.stato})` +
        (j.cauzioniRipristinate ? `, ${j.cauzioniRipristinate} cauzione/i rimessa/e` : '') +
        '. Se serve, rimanda il contratto.'
      )
      onFatto?.()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setInCorso(false)
    }
  }

  if (fatto) return <span className="text-xs text-green-500">Ripristinata</span>
  return (
    <button
      type="button"
      disabled={inCorso}
      onClick={(e) => {
        e.stopPropagation()
        if (window.confirm(`Ripristinare la prenotazione${etichetta ? ` ${etichetta}` : ''}? Torna com'era prima dell'eliminazione.`)) ripristina(false)
      }}
      className="mt-1 px-2.5 py-1 text-xs rounded-full border border-dr7-gold/50 text-dr7-gold hover:bg-dr7-gold/10 disabled:opacity-50"
    >
      {inCorso ? 'Ripristino...' : 'Ripristina'}
    </button>
  )
}
