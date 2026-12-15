import { oggiRoma } from '../../../utils/pianoRate'

/** Stato di una rata, scritto allo stesso modo in tutto il gestionale. */
export interface StatoRataDati {
  stato: string
  scadenza: string
  contract_id: string | null
  carta_esito: string | null
  link_inviato_at: string | null
  pagata_con: string | null
  pagata_at: string | null
  /** Rata di un piano su IBAN: niente carta e niente link. */
  iban?: string | null
}

export const euroRata = (cents: number) => `€ ${(cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const dataRata = (iso: string | null) => {
  if (!iso) return '—'
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00Z`) : new Date(iso)
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
}

export default function StatoRata({ r }: { r: StatoRataDati }) {
  if (r.stato === 'pagata') {
    return <span className="text-emerald-700 dark:text-emerald-400">Pagata {dataRata(r.pagata_at)}{r.pagata_con ? ` (${r.pagata_con === 'iban' ? 'IBAN' : r.pagata_con})` : ''}</span>
  }
  if (r.stato === 'in_lavorazione') return <span>Addebito in corso</span>
  if (r.scadenza.slice(0, 10) <= oggiRoma()) {
    return (
      <span className="text-red-600 dark:text-red-400">
        Da pagare{r.iban ? ' — addebito su IBAN' : ''}{r.carta_esito ? ` — carta: ${r.carta_esito}` : ''}{r.link_inviato_at ? ` — link inviato ${dataRata(r.link_inviato_at)}` : ''}
      </span>
    )
  }
  return <span>In programma{r.iban ? ' (IBAN)' : r.contract_id ? ' (carta)' : ' (link)'}</span>
}
