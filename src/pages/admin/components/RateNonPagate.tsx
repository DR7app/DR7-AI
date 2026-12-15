import { useEffect, useState } from 'react'
import { leggiRate, type RataElenco } from '../../../utils/rateElenco'
import { giorniTra, oggiRoma } from '../../../utils/pianoRate'
import { isTestPlate } from '../../../utils/testPlates'
import { logger } from '../../../utils/logger'
import StatoRata, { dataRata, euroRata } from './StatoRata'

/**
 * 15/12/2026 (direzione): in "In attesa di pagamento" si vedono le rate
 * scadute (oggi compreso) e non pagate. Sola informazione: l'importo e' gia'
 * dentro il residuo della prenotazione, quindi NON si somma ai totali sopra.
 */
export default function RateNonPagate({ aggiorna }: { aggiorna: unknown }) {
  const [rate, setRate] = useState<RataElenco[]>([])
  const [errore, setErrore] = useState(false)

  useEffect(() => {
    let annullato = false
    leggiRate(oggiRoma())
      .then(r => { if (!annullato) { setRate(r.filter(x => !isTestPlate(x.targa))); setErrore(false) } })
      .catch(e => { logger.error('[RateNonPagate]', e); if (!annullato) setErrore(true) })
    return () => { annullato = true }
  }, [aggiorna])

  if (errore) return <p className="text-sm text-red-600 dark:text-red-400">Rate non pagate: lettura non riuscita. Ricarica la pagina.</p>
  if (!rate.length) return null

  const oggi = oggiRoma()
  return (
    <div className="bg-theme-bg-secondary border border-red-500/30 rounded-2xl p-4">
      <div className="flex items-baseline justify-between gap-3 flex-wrap mb-2">
        <h3 className="text-sm font-bold text-theme-text-primary">Rate non pagate ({rate.length})</h3>
        <span className="text-sm font-bold text-red-600 dark:text-red-400 tabular-nums">{euroRata(rate.reduce((s, r) => s + r.importo_cents, 0))}</span>
      </div>
      <div className="max-h-80 overflow-y-auto divide-y divide-theme-border">
        {rate.map(r => {
          const ritardo = giorniTra(r.scadenza.slice(0, 10), oggi)
          return (
            <div key={r.id} className="py-2 flex items-start justify-between gap-3">
              <div className="min-w-0 text-xs">
                <div className="text-sm font-medium text-theme-text-primary">{r.cliente}</div>
                <div className="text-theme-text-muted">
                  Rata {r.numero} · {[r.veicolo, r.targa].filter(Boolean).join(' · ') || 'Prenotazione'} · rif. {r.booking_id.slice(0, 8).toUpperCase()}
                </div>
                <div className="text-theme-text-secondary break-words"><StatoRata r={r} /></div>
              </div>
              <div className="text-right text-xs whitespace-nowrap">
                <div className="text-sm font-bold text-theme-text-primary tabular-nums">{euroRata(r.importo_cents)}</div>
                <div className="text-theme-text-muted">{dataRata(r.scadenza)}</div>
                <div className="text-theme-text-muted">{ritardo <= 0 ? 'scade oggi' : ritardo === 1 ? '1 giorno di ritardo' : `${ritardo} giorni di ritardo`}</div>
              </div>
            </div>
          )
        })}
      </div>
      <p className="text-[11px] text-theme-text-muted mt-2">Importi gia' compresi nel residuo delle prenotazioni qui sotto.</p>
    </div>
  )
}
