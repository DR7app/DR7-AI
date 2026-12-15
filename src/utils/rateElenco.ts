/**
 * 15/12/2026 (direzione): tutte le rate di tutti i clienti in un posto solo.
 * Usato da Amministrazione > Pagamenti a rate (RateTab) e dal riquadro
 * "Rate non pagate" di In attesa di pagamento.
 *
 * Sola lettura: addebiti e link restano a rate-prelievo-cron.
 */
import { supabase } from '../supabaseClient'
import { fetchAllRows } from './fetchAllRows'
import { pianiSuConto } from './ibanRate'

export interface RataElenco {
  id: string
  booking_id: string
  piano_id: string | null
  /** IBAN del piano, se le rate si addebitano sul conto. */
  iban: string | null
  numero: number
  scadenza: string
  importo_cents: number
  stato: 'da_pagare' | 'in_lavorazione' | 'pagata' | 'annullata'
  contract_id: string | null
  carta_esito: string | null
  link_inviato_at: string | null
  pagata_con: string | null
  pagata_at: string | null
  nexi_order_id: string | null
  /** Rate attive (non annullate) della stessa prenotazione. */
  totaleRate: number
  cliente: string
  telefono: string
  veicolo: string
  targa: string
  /** Id trovati sulla prenotazione: scheda cliente oppure account del sito. */
  idCliente: string[]
}

export type FiltroRate = 'ritardo' | 'oggi' | 'arrivo' | 'pagate' | 'tutte'

const PRENOTAZIONE_ANNULLATA = new Set(['cancelled', 'canceled', 'annullata', 'deleted'])

export const rataPagata = (r: Pick<RataElenco, 'stato'>) => r.stato === 'pagata'
/** Da incassare adesso: scaduta oggi o prima e non ancora pagata. */
export const rataDaIncassare = (r: Pick<RataElenco, 'stato' | 'scadenza'>, oggi: string) =>
  (r.stato === 'da_pagare' || r.stato === 'in_lavorazione') && r.scadenza.slice(0, 10) <= oggi

export function rataNelFiltro(r: Pick<RataElenco, 'stato' | 'scadenza'>, filtro: FiltroRate, oggi: string): boolean {
  const giorno = r.scadenza.slice(0, 10)
  switch (filtro) {
    case 'ritardo': return !rataPagata(r) && giorno < oggi
    // Le rate di oggi restano qui anche dopo l'incasso: si vede com'e' andata.
    case 'oggi': return giorno === oggi
    case 'arrivo': return !rataPagata(r) && giorno > oggi
    case 'pagate': return rataPagata(r)
    default: return true
  }
}

/** Da pagare: la piu' vecchia in cima. Pagate: l'ultimo incasso in cima. */
export function ordinaRate<T extends Pick<RataElenco, 'stato' | 'scadenza' | 'pagata_at' | 'numero'>>(rate: T[]): T[] {
  return [...rate].sort((a, b) => {
    if (rataPagata(a) !== rataPagata(b)) return rataPagata(a) ? 1 : -1
    if (rataPagata(a)) return String(b.pagata_at || '').localeCompare(String(a.pagata_at || ''))
    return a.scadenza.localeCompare(b.scadenza) || a.numero - b.numero
  })
}

/**
 * Legge le rate (annullate escluse) con cliente e veicolo. Le rate non pagate
 * di una prenotazione annullata non si mostrano: il server non le addebita.
 * Lancia l'errore: chi chiama decide se mostrarlo.
 */
export async function leggiRate(soloDaIncassareAl?: string): Promise<RataElenco[]> {
  const { data: righe, error } = await fetchAllRows<any>((da, a) => {
    let q = supabase.from('booking_rate')
      .select('id, booking_id, piano_id, numero, scadenza, importo_cents, stato, contract_id, carta_esito, link_inviato_at, pagata_con, pagata_at, nexi_order_id')
      .neq('stato', 'annullata')
    if (soloDaIncassareAl) q = q.in('stato', ['da_pagare', 'in_lavorazione']).lte('scadenza', soloDaIncassareAl)
    return q.order('scadenza').order('id').range(da, a)
  })
  if (error) throw error

  const ids = [...new Set(righe.map(r => r.booking_id as string))]
  const blocchi: string[][] = []
  for (let i = 0; i < ids.length; i += 100) blocchi.push(ids.slice(i, i + 100))
  const risposte = await Promise.all(blocchi.map(b => supabase.from('bookings')
    .select('id, status, user_id, customer_name, customer_phone, vehicle_name, vehicle_plate, bd_customer:booking_details->customer, bd_customer_id:booking_details->>customer_id')
    .in('id', b)))
  const pren = new Map<string, any>()
  for (const r of risposte) {
    if (r.error) throw r.error
    for (const b of r.data || []) pren.set(b.id, b)
  }

  const suConto = await pianiSuConto(supabase, righe.map(r => r.piano_id))
  const conteggio = new Map<string, number>()
  for (const r of righe) conteggio.set(r.booking_id, (conteggio.get(r.booking_id) || 0) + 1)

  return righe.flatMap((r): RataElenco[] => {
    const b = pren.get(r.booking_id)
    if (!rataPagata(r) && (!b || PRENOTAZIONE_ANNULLATA.has(String(b.status || '').toLowerCase()))) return []
    const c = b?.bd_customer || {}
    return [{
      ...r,
      iban: suConto.get(r.piano_id) || null,
      totaleRate: conteggio.get(r.booking_id) || 0,
      cliente: b?.customer_name || c.fullName || 'Cliente',
      telefono: b?.customer_phone || c.phone || '',
      veicolo: b?.vehicle_name || '',
      targa: b?.vehicle_plate || '',
      idCliente: [...new Set([c.customerId, c.id, b?.bd_customer_id, b?.user_id].filter(Boolean) as string[])],
    }]
  })
}

/** Scheda cliente (customers_extended.id) a partire dagli id della prenotazione. */
export async function trovaSchedaCliente(ids: string[]): Promise<string | null> {
  const validi = ids.filter(i => /^[0-9a-f-]{36}$/i.test(i))
  if (!validi.length) return null
  const { data: perId } = await supabase.from('customers_extended').select('id').in('id', validi).limit(1)
  if (perId?.[0]) return perId[0].id
  const { data: perAccount } = await supabase.from('customers_extended').select('id').in('user_id', validi).limit(1)
  return perAccount?.[0]?.id || null
}
