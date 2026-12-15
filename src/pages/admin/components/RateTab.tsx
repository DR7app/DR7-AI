import { useCallback, useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import BarraRicerca from '../../../components/admin/BarraRicerca'
import { ScheletroPagina } from '../../../components/Scheletro'
import { corrispondeRicerca } from '../../../utils/ricerca'
import { oggiRoma } from '../../../utils/pianoRate'
import { logger } from '../../../utils/logger'
import { leggiRate, ordinaRate, rataNelFiltro, trovaSchedaCliente, type FiltroRate, type RataElenco } from '../../../utils/rateElenco'
import StatoRata, { dataRata, euroRata } from './StatoRata'
import ReportClienteModal from './ReportClienteModal'

/**
 * 15/12/2026 (direzione): Amministrazione > Pagamenti a rate. Tutte le rate di
 * tutti i clienti: in ritardo, di oggi, in arrivo, pagate. Sola lettura: gli
 * addebiti li fa rate-prelievo-cron. Cliccando il cliente si apre la Scheda.
 */

const FILTRI: { id: FiltroRate; label: string }[] = [
  { id: 'ritardo', label: 'In ritardo' },
  { id: 'oggi', label: 'Oggi' },
  { id: 'arrivo', label: 'In arrivo' },
  { id: 'pagate', label: 'Pagate' },
  { id: 'tutte', label: 'Tutte' },
]

// Da md in su: cinque colonne. Sul telefono: due righe per rata, niente scorrimento laterale.
const COLONNE = 'md:grid md:grid-cols-[minmax(0,2fr)_80px_100px_120px_minmax(0,2.5fr)] md:gap-x-4'

export default function RateTab() {
  const [rate, setRate] = useState<RataElenco[] | null>(null)
  const [errore, setErrore] = useState<string | null>(null)
  const [caricando, setCaricando] = useState(false)
  const [filtro, setFiltro] = useState<FiltroRate>('tutte')
  const [cerca, setCerca] = useState('')
  const [schedaId, setSchedaId] = useState<string | null>(null)

  const carica = useCallback(async () => {
    setCaricando(true)
    try {
      setRate(await leggiRate())
      setErrore(null)
    } catch (e) {
      logger.error('[RateTab]', e)
      setErrore((e as { message?: string })?.message || 'errore di lettura')
    } finally {
      setCaricando(false)
    }
  }, [])
  useEffect(() => { void carica() }, [carica])

  const oggi = oggiRoma()
  const trovate = useMemo(
    () => (rate || []).filter(r => corrispondeRicerca(cerca, [r.cliente, r.telefono, r.veicolo, r.targa, r.booking_id.slice(0, 8)])),
    [rate, cerca],
  )
  const visibili = useMemo(() => ordinaRate(trovate.filter(r => rataNelFiltro(r, filtro, oggi))), [trovate, filtro, oggi])

  async function apriScheda(r: RataElenco) {
    const id = await trovaSchedaCliente(r.idCliente)
    if (id) setSchedaId(id)
    else toast.error('Scheda cliente non trovata per questa prenotazione')
  }

  if (!rate && !errore) return <ScheletroPagina card={4} righe={8} />

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-xl lg:text-2xl font-bold text-theme-text-primary">Pagamenti a rate</h2>
        <button type="button" onClick={() => void carica()} disabled={caricando} className="px-4 py-2 rounded-full text-sm border border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover disabled:opacity-50">
          {caricando ? 'Aggiorno...' : 'Aggiorna'}
        </button>
      </div>

      {errore && <p className="text-sm text-red-600 dark:text-red-400">Rate non lette: {errore}</p>}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {FILTRI.map(f => {
          const gruppo = trovate.filter(r => rataNelFiltro(r, f.id, oggi))
          const attivo = filtro === f.id
          return (
            <button key={f.id} type="button" aria-pressed={attivo} onClick={() => setFiltro(f.id)}
              className={`text-left rounded-2xl border p-3 bg-theme-bg-secondary transition-colors ${attivo ? 'border-dr7-gold' : 'border-theme-border hover:bg-theme-bg-hover'}`}>
              <div className="text-xs text-theme-text-muted">{f.label} ({gruppo.length})</div>
              <div className={`text-lg font-bold tabular-nums whitespace-nowrap ${f.id === 'ritardo' && gruppo.length ? 'text-red-600 dark:text-red-400' : 'text-theme-text-primary'}`}>
                {euroRata(gruppo.reduce((s, r) => s + r.importo_cents, 0))}
              </div>
            </button>
          )
        })}
      </div>

      <BarraRicerca value={cerca} onChange={setCerca} placeholder="Cerca cliente, telefono, targa..." />

      {visibili.length === 0 ? (
        !errore && <p className="text-sm text-theme-text-muted py-8 text-center">Nessuna rata qui.</p>
      ) : (
        <div className="bg-theme-bg-secondary border border-theme-border rounded-2xl divide-y divide-theme-border">
          <div className={`hidden ${COLONNE} p-3 text-xs font-medium text-theme-text-muted`}>
            <div>Cliente</div><div>Rata</div><div>Scadenza</div><div className="text-right">Importo</div><div>Stato</div>
          </div>
          {visibili.map(r => (
            <div key={r.id} className={`grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 ${COLONNE} p-3 text-sm`}>
              <div className="min-w-0">
                <button type="button" onClick={() => void apriScheda(r)} className="text-left font-medium text-theme-text-primary hover:text-dr7-gold">{r.cliente}</button>
                <div className="text-xs text-theme-text-muted">{[r.veicolo, r.targa].filter(Boolean).join(' · ')} · rif. {r.booking_id.slice(0, 8).toUpperCase()}</div>
              </div>
              <div className="order-3 md:order-none text-theme-text-secondary"><span className="md:hidden">Rata </span>{r.numero} su {r.totaleRate}</div>
              <div className="order-4 md:order-none text-right md:text-left text-theme-text-secondary tabular-nums">{dataRata(r.scadenza)}</div>
              <div className="text-right font-semibold text-theme-text-primary tabular-nums whitespace-nowrap">{euroRata(r.importo_cents)}</div>
              <div className="order-5 md:order-none col-span-2 md:col-span-1 min-w-0 break-words text-theme-text-secondary">
                <StatoRata r={r} />
                {r.nexi_order_id && <div className="text-xs text-theme-text-muted">Nexi {r.nexi_order_id}</div>}
              </div>
            </div>
          ))}
        </div>
      )}

      {schedaId && <ReportClienteModal customerId={schedaId} onClose={() => setSchedaId(null)} />}
    </div>
  )
}
