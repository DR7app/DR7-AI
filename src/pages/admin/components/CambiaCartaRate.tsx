import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { authFetch } from '../../../utils/authFetch'
import { listCardsFromMetadata } from '../../../utils/nexiCards'

/**
 * PAGAMENTO A RATE — "Cambia carta" di un piano (11/12/2026, direzione).
 * Usato nel riquadro rate della prenotazione e nella scheda cliente.
 *
 *  - carta gia' salvata del cliente: diventa subito la carta delle rate non
 *    pagate (le pagate restano come sono);
 *  - "Nuova carta dal cliente": parte al cliente il link Nexi di verifica a
 *    0 euro; quando la carta e' verificata diventa la carta delle rate. Fino
 *    ad allora resta quella di prima.
 * Lavoro lato server: rate-cambia-carta + nexi-payment-callback.
 */

const NUOVA = '__nuova__'

export default function CambiaCartaRate({ pianoId, pianiPratica, customerId, cartaAttuale, onCambiata }: {
  pianoId: string
  /** Tutti i piani della pratica del cliente: il link in attesa puo' essere partito da uno qualsiasi. */
  pianiPratica?: string[]
  customerId: string | null
  cartaAttuale: string | null
  onCambiata?: () => void
}) {
  const [aperto, setAperto] = useState(false)
  const [carte, setCarte] = useState<{ contractId: string; etichetta: string }[]>([])
  const [scelta, setScelta] = useState(NUOVA)
  const [invio, setInvio] = useState(false)
  const [inAttesa, setInAttesa] = useState<{ link: string; at: string } | null>(null)

  // Stringa, non array: un array nuovo a ogni render rifarebbe la lettura all'infinito.
  const chiavePiani = (pianiPratica?.length ? pianiPratica : [pianoId]).join(',')
  const caricaAttesa = useCallback(async () => {
    const { data } = await supabase.from('nexi_transactions')
      .select('payment_link, created_at')
      .eq('status', 'pending')
      .filter('metadata->>payment_purpose', 'eq', 'cambio_carta_rate')
      .filter('metadata->>piano_id', 'in', `(${chiavePiani})`)
      .order('created_at', { ascending: false }).limit(1)
    const r = data?.[0]
    setInAttesa(r ? { link: r.payment_link, at: r.created_at } : null)
  }, [chiavePiani])

  useEffect(() => { void caricaAttesa() }, [caricaAttesa])

  useEffect(() => {
    if (!aperto || !customerId) return
    supabase.from('customers_extended').select('metadata').eq('id', customerId).maybeSingle()
      .then(({ data }) => {
        const lista = listCardsFromMetadata(data?.metadata)
          .filter(c => !c.nonAddebitabile && c.contractId !== cartaAttuale)
          .map(c => ({
            contractId: c.contractId,
            etichetta: [c.maskedPan, c.circuit || c.brand].filter(Boolean).join(' · ') || 'Carta salvata (numero non disponibile)',
          }))
        setCarte(lista)
      })
  }, [aperto, customerId, cartaAttuale])

  // 11/12/2026 (direzione): "Rinvia tokenizzazione" = nuovo link a 0 euro, senza aprire il menu.
  async function conferma(forzaNuova = false) {
    const nuova = forzaNuova || scelta === NUOVA
    const testo = nuova
      ? 'Mandare al cliente il link per registrare una nuova carta (verifica a 0 euro, nessun addebito)?\n\nFinche\' il cliente non la registra, le rate restano sulla carta attuale.'
      : 'Usare questa carta per tutte le rate non ancora pagate della pratica del cliente? Le rate gia\' pagate non cambiano.'
    if (!window.confirm(testo)) return
    setInvio(true)
    try {
      const carta = carte.find(c => c.contractId === scelta)
      const res = await authFetch('/.netlify/functions/rate-cambia-carta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nuova ? { pianoId, nuovaCarta: true } : { pianoId, contractId: scelta, etichetta: carta?.etichetta || null }),
      })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`)
      if (nuova) {
        if (out.inviato) toast.success('Link di verifica carta inviato al cliente su WhatsApp')
        else toast('Link creato ma WhatsApp non partito (telefono mancante o messaggio Pro "Cambio carta rate" non attivo): copialo e mandalo tu.', { duration: 9000, icon: '!' })
        await caricaAttesa()
      } else {
        toast.success('Carta delle rate cambiata')
      }
      setAperto(false)
      onCambiata?.()
    } catch (e) {
      toast.error('Carta non cambiata: ' + ((e as Error).message || ''))
    } finally {
      setInvio(false)
    }
  }

  const stile = 'w-full bg-theme-bg-tertiary border border-theme-border-light rounded-lg px-3 py-2 text-sm text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-dr7-gold'

  return (
    <div className="space-y-2">
      {inAttesa && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          In attesa della nuova carta dal cliente (link del {new Date(inAttesa.at).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })})
          {' — '}
          <button
            type="button"
            onClick={() => { void navigator.clipboard.writeText(inAttesa.link).then(() => toast.success('Link copiato')) }}
            className="underline"
          >copia link</button>
        </p>
      )}
      {!aperto ? (
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={() => setAperto(true)} className="text-xs text-dr7-gold hover:underline">Cambia carta</button>
          <button type="button" onClick={() => { void conferma(true) }} disabled={invio} className="text-xs text-dr7-gold hover:underline disabled:opacity-50">
            {invio ? 'Invio...' : 'Rinvia tokenizzazione (link 0 €)'}
          </button>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row gap-2">
          <select value={scelta} onChange={e => setScelta(e.target.value)} className={stile}>
            <option value={NUOVA}>Nuova carta dal cliente (link di verifica a 0 €)</option>
            {carte.map(c => <option key={c.contractId} value={c.contractId}>{c.etichetta}</option>)}
          </select>
          <div className="flex gap-2 shrink-0">
            <button type="button" onClick={() => setAperto(false)} className="px-3 py-1.5 rounded-lg text-xs border border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover">Chiudi</button>
            <button type="button" onClick={() => { void conferma() }} disabled={invio} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50">
              {invio ? 'Invio...' : 'Conferma'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
