import { useCallback, useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import MoneyInput from '../../../components/MoneyInput'
import { listCardsFromMetadata } from '../../../utils/nexiCards'
import {
  CONFIG_RATE_DEFAULT, ETICHETTE_FREQUENZA, GIORNI_SETTIMANA, RATE_CONFIG_KEY,
  calcolaPianoRate, normalizzaConfigRate, oggiRoma, type ConfigRate, type Frequenza,
} from '../../../utils/pianoRate'

/**
 * PAGAMENTO A RATE nella prenotazione (11/12/2026, direzione).
 *
 * Acconto = Importo Pagato. Il resto (Totale - Pagato) va in rate di importo
 * fisso: ogni settimana, ogni 2 settimane o ogni mese, nel giorno scelto.
 * Il giorno della rata il server addebita la carta Nexi scelta; se non passa,
 * o senza carta, parte il link (rate-prelievo-cron). Regole: Centralina Pro >
 * Pagamento a rate.
 *
 * Le rate si salvano subito (tabella booking_rate), non con il Salva della
 * prenotazione. Tabella non ancora creata = il riquadro non compare.
 */

interface Rata {
  id: string
  numero: number
  scadenza: string
  importo_cents: number
  stato: 'da_pagare' | 'in_lavorazione' | 'pagata' | 'annullata'
  contract_id: string | null
  carta_esito: string | null
  link_inviato_at: string | null
  pagata_con: string | null
  pagata_at: string | null
}

const euro = (cents: number) => `€ ${(cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const dataIt = (iso: string | null) => {
  if (!iso) return '—'
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00Z`) : new Date(iso)
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
}
const centesimi = (v: string) => Math.round((parseFloat(String(v).replace(',', '.')) || 0) * 100)

export default function PianoRateBox({ bookingId, customerId, totaleEur, pagatoEur }: {
  bookingId: string
  customerId?: string | null
  totaleEur: number
  pagatoEur: number
}) {
  const [disponibile, setDisponibile] = useState<boolean | null>(null)
  const [rate, setRate] = useState<Rata[]>([])
  const [config, setConfig] = useState<ConfigRate>(CONFIG_RATE_DEFAULT)
  const [carte, setCarte] = useState<{ contractId: string; etichetta: string }[]>([])
  const [aperto, setAperto] = useState(false)
  const [importoRata, setImportoRata] = useState('')
  const [frequenza, setFrequenza] = useState<Frequenza>('mensile')
  const [giorno, setGiorno] = useState(new Date().getDate())
  const [inizio, setInizio] = useState(oggiRoma())
  const [carta, setCarta] = useState('')
  const [salvataggio, setSalvataggio] = useState(false)

  const carica = useCallback(async () => {
    const { data, error } = await supabase
      .from('booking_rate')
      .select('id, numero, scadenza, importo_cents, stato, contract_id, carta_esito, link_inviato_at, pagata_con, pagata_at')
      .eq('booking_id', bookingId)
      .order('numero', { ascending: true })
    if (error) {
      // Migrazione 20261211_booking_rate non ancora eseguita: niente riquadro.
      console.warn('[rate] tabella booking_rate non disponibile:', error.message)
      setDisponibile(false)
      return
    }
    setRate((data || []) as Rata[])
    setDisponibile(true)
  }, [bookingId])

  useEffect(() => { void carica() }, [carica])

  useEffect(() => {
    supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      .then(({ data }) => setConfig(normalizzaConfigRate(((data?.config as Record<string, unknown>) || {})[RATE_CONFIG_KEY])))
  }, [])

  useEffect(() => {
    if (!customerId) { setCarte([]); return }
    supabase.from('customers_extended').select('metadata').eq('id', customerId).maybeSingle()
      .then(({ data }) => {
        // Solo carte tokenizzate e addebitabili: una carta "non addebitabile"
        // (pagata senza tokenizzazione, 01/09-09/10) farebbe fallire ogni rata.
        const lista = listCardsFromMetadata(data?.metadata).filter(c => !c.nonAddebitabile).map(c => ({
          contractId: c.contractId,
          etichetta: [c.maskedPan, c.circuit || c.brand].filter(Boolean).join(' · ') || c.contractId,
          predefinita: c.isDefault,
        }))
        setCarte(lista)
        const pred = lista.find(c => c.predefinita) || lista[0]
        setCarta(pred ? pred.contractId : '')
      })
  }, [customerId])

  const restoCents = Math.max(0, Math.round(totaleEur * 100) - Math.round(pagatoEur * 100))
  const anteprima = useMemo(
    () => calcolaPianoRate({ restoCents, rataCents: centesimi(importoRata), frequenza, giorno, inizio }),
    [restoCents, importoRata, frequenza, giorno, inizio],
  )

  const attive = rate.filter(r => r.stato !== 'annullata')
  // Un piano nuovo si puo' impostare quando non c'e' nessuna rata ancora da pagare.
  const inCorso = rate.some(r => r.stato === 'da_pagare' || r.stato === 'in_lavorazione')
  // I numeri continuano dopo le rate gia' esistenti (pagate o annullate restano nello storico).
  const ultimoNumero = rate.reduce((m, r) => Math.max(m, r.numero), 0)

  async function creaPiano() {
    if (restoCents <= 0) return toast.error('Niente da rateizzare: Importo Pagato copre gia\' il Totale')
    if (!anteprima.length) return toast.error('Inserisci l\'importo della rata')
    if (anteprima.length > config.max_rate) return toast.error(`Troppe rate (${anteprima.length}): il massimo in Centralina Pro e' ${config.max_rate}`)
    const testo = `Creare ${anteprima.length} rate per ${euro(restoCents)}?\n\n`
      + `${carta ? 'Ogni rata si addebita sulla carta scelta; se non passa, parte il link di pagamento.' : 'Nessuna carta: per ogni rata parte il link di pagamento.'}\n\n`
      + 'Totale e Importo Pagato devono essere gia\' salvati sulla prenotazione.'
    if (!window.confirm(testo)) return
    setSalvataggio(true)
    try {
      const { data: utente } = await supabase.auth.getUser()
      const { error } = await supabase.from('booking_rate').insert(anteprima.map(r => ({
        booking_id: bookingId,
        numero: ultimoNumero + r.numero,
        scadenza: r.scadenza,
        importo_cents: r.importo_cents,
        contract_id: carta || null,
        creato_da: utente?.user?.email || null,
      })))
      if (error) throw error
      toast.success(`Piano di ${anteprima.length} rate creato`)
      setAperto(false)
      await carica()
    } catch (e) {
      toast.error('Piano non creato: ' + ((e as Error).message || ''))
    } finally {
      setSalvataggio(false)
    }
  }

  async function annullaPiano() {
    if (!window.confirm('Annullare tutte le rate non ancora pagate? Le rate pagate restano.')) return
    const { error } = await supabase.from('booking_rate').update({ stato: 'annullata' }).eq('booking_id', bookingId).eq('stato', 'da_pagare')
    if (error) return toast.error('Annullamento non riuscito: ' + error.message)
    toast.success('Rate non pagate annullate')
    await carica()
  }

  if (!disponibile) return null

  const stile = 'w-full bg-theme-bg-tertiary border border-theme-border-light rounded-lg px-3 py-2 text-sm text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-dr7-gold'

  return (
    <div className="p-3 rounded-lg border border-theme-border space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wider text-theme-text-secondary">Pagamento a rate</p>
        {!inCorso && !aperto && (
          <button type="button" onClick={() => setAperto(true)} className="text-xs text-dr7-gold hover:underline">Imposta rate</button>
        )}
      </div>
      {!config.attivo && (
        <p className="text-xs text-amber-700 dark:text-amber-400">Addebiti automatici spenti in Centralina Pro: le rate non partono da sole.</p>
      )}

      {attive.length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-theme-text-muted">
              <thead className="text-theme-text-secondary uppercase">
                <tr><th className="py-1 pr-2">Rata</th><th className="py-1 pr-2">Scadenza</th><th className="py-1 pr-2 text-right">Importo</th><th className="py-1">Stato</th></tr>
              </thead>
              <tbody className="divide-y divide-theme-border">
                {attive.map(r => (
                  <tr key={r.id}>
                    <td className="py-1.5 pr-2">{r.numero}</td>
                    <td className="py-1.5 pr-2">{dataIt(r.scadenza)}</td>
                    <td className="py-1.5 pr-2 text-right text-theme-text-primary tabular-nums">{euro(r.importo_cents)}</td>
                    <td className="py-1.5">
                      {r.stato === 'pagata'
                        ? <span className="text-emerald-700 dark:text-emerald-400">Pagata {dataIt(r.pagata_at)}{r.pagata_con ? ` (${r.pagata_con})` : ''}</span>
                        : r.stato === 'in_lavorazione'
                          ? <span>Addebito in corso</span>
                          : r.scadenza <= oggiRoma()
                            ? <span className="text-red-600 dark:text-red-400">
                                Da pagare{r.carta_esito ? ` — carta: ${r.carta_esito}` : ''}{r.link_inviato_at ? ` — link inviato ${dataIt(r.link_inviato_at)}` : ''}
                              </span>
                            : <span>In programma{r.contract_id ? ' (carta)' : ' (link)'}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-between items-center text-xs">
            <span className="text-theme-text-muted">
              Pagate {euro(attive.filter(r => r.stato === 'pagata').reduce((s, r) => s + r.importo_cents, 0))} su {euro(attive.reduce((s, r) => s + r.importo_cents, 0))}
            </span>
            {attive.some(r => r.stato === 'da_pagare') && (
              <button type="button" onClick={annullaPiano} className="text-red-600 dark:text-red-400 hover:underline">Annulla rate non pagate</button>
            )}
          </div>
        </>
      )}

      {!inCorso && aperto && (
        <div className="space-y-3">
          <p className="text-xs text-theme-text-muted">
            Acconto = Importo Pagato. Da rateizzare: <span className="text-theme-text-primary font-medium">{euro(restoCents)}</span>
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-theme-text-secondary mb-1">Importo di ogni rata (€)</label>
              <MoneyInput value={importoRata} onChange={setImportoRata} className={stile} />
            </div>
            <div>
              <label className="block text-xs text-theme-text-secondary mb-1">Frequenza</label>
              <select
                value={frequenza}
                onChange={e => {
                  const f = e.target.value as Frequenza
                  setFrequenza(f)
                  setGiorno(f === 'mensile' ? new Date().getDate() : ((new Date().getDay() + 6) % 7) + 1)
                }}
                className={stile}
              >
                {(Object.keys(ETICHETTE_FREQUENZA) as Frequenza[]).map(f => <option key={f} value={f}>{ETICHETTE_FREQUENZA[f]}</option>)}
              </select>
            </div>
            {frequenza !== 'giornaliero' && <div>
              <label className="block text-xs text-theme-text-secondary mb-1">{frequenza === 'mensile' ? 'Giorno del mese' : 'Giorno della settimana'}</label>
              <select value={giorno} onChange={e => setGiorno(Number(e.target.value))} className={stile}>
                {frequenza === 'mensile'
                  ? Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{`Il ${i + 1}`}</option>)
                  : GIORNI_SETTIMANA.map((g, i) => <option key={g} value={i + 1}>{g}</option>)}
              </select>
            </div>}
            <div>
              <label className="block text-xs text-theme-text-secondary mb-1">Prima rata a partire dal</label>
              <input type="date" value={inizio} onChange={e => setInizio(e.target.value)} className={stile} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs text-theme-text-secondary mb-1">Carta da addebitare</label>
              <select value={carta} onChange={e => setCarta(e.target.value)} className={stile}>
                {carte.map(c => <option key={c.contractId} value={c.contractId}>{c.etichetta}</option>)}
                <option value="">Nessuna carta: solo link di pagamento</option>
              </select>
              {!carte.length && <p className="text-xs text-theme-text-muted mt-1">Il cliente non ha carte salvate: per ogni rata partira' il link.</p>}
            </div>
          </div>

          {anteprima.length > 0 && (
            <div className="text-xs text-theme-text-muted bg-theme-bg-tertiary rounded-lg p-2 max-h-40 overflow-y-auto">
              {anteprima.map(r => (
                <div key={r.numero} className="flex justify-between py-0.5">
                  <span>Rata {r.numero} — {dataIt(r.scadenza)}</span>
                  <span className="text-theme-text-primary tabular-nums">{euro(r.importo_cents)}</span>
                </div>
              ))}
              {anteprima.length > config.max_rate && (
                <p className="text-red-600 dark:text-red-400 pt-1">Oltre il massimo di {config.max_rate} rate (Centralina Pro).</p>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAperto(false)} className="px-3 py-1.5 rounded-lg text-xs border border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover">Chiudi</button>
            <button
              type="button"
              onClick={creaPiano}
              disabled={salvataggio || !anteprima.length}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50"
            >
              {salvataggio ? 'Creazione...' : `Crea ${anteprima.length || ''} rate`}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
