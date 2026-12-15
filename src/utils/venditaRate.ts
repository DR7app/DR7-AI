/**
 * VENDITA DEL VEICOLO con anticipo, rate e riscatto finale (15/12/2026, direzione).
 *
 * Ogni prenotazione a rate di un'auto ha tre contratti: noleggio, vendita
 * ("Integrazione al contratto di noleggio") e autorizzazione all'addebito.
 * Qui i dati della Scheda economica che il gestionale non sa gia' e le regole
 * per scriverla; il PDF lo fa netlify/functions/vendita-rate-init.
 *
 * I dati stanno in bookings.booking_details.vendita_rate (nessuna colonna nuova).
 */
import type { RataCalcolata } from './pianoRate'

export interface DatiVendita {
  telaio: string
  /** YYYY-MM-DD */
  immatricolazione: string
  km: string
  anticipoCents: number
  /** YYYY-MM-DD, '' se non c'e' anticipo. */
  anticipoData: string
  /** 0 = nessun riscatto. */
  riscattoCents: number
  riscattoData: string
}

/** Quello che si legge da booking_details.vendita_rate. */
export interface VenditaSalvata extends DatiVendita {
  pianoId: string
  /** Numero della rata che e' il riscatto, null se non c'e'. */
  numeroRiscatto: number | null
  documento_url?: string | null
  firma_request_ids?: string[]
  firma_inviata_at?: string | null
  errore?: string | null
}

export interface SerieRate { n: number; importoCents: number; giorno: number; dal: string; al: string }

type Rata = Pick<RataCalcolata, 'scadenza' | 'importo_cents'>

const ISO = /^\d{4}-\d{2}-\d{2}$/
const pezzi = (d: string) => ({ mese: +d.slice(0, 4) * 12 + +d.slice(5, 7) - 1, g: +d.slice(8, 10), ultimo: new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).getUTCDate() })

/**
 * La Scheda ha tre serie di rate MENSILI (n., importo, giorno, dal, al).
 * Raggruppa il calendario in serie con stesso importo, stesso giorno e mesi
 * consecutivi: "due volte al mese" = due serie. null = non ci sta in tre serie
 * (es. rate settimanali). `giorni` = giorni scelti nel piano, per i mesi corti
 * (il 31 a febbraio cade il 28).
 */
export function serieRate(rate: Rata[], giorni: number[] = []): SerieRate[] | null {
  const serie: { n: number; imp: number; min: number; max: number; mese: number; dal: string; al: string }[] = []
  for (const r of [...rate].sort((a, b) => a.scadenza.localeCompare(b.scadenza))) {
    const { mese, g, ultimo } = pezzi(r.scadenza)
    const max = g === ultimo ? 31 : g
    const s = serie.find(x => x.imp === r.importo_cents && x.mese + 1 === mese && Math.max(x.min, g) <= Math.min(x.max, max))
    if (s) Object.assign(s, { n: s.n + 1, mese, min: Math.max(s.min, g), max: Math.min(s.max, max), al: r.scadenza })
    else serie.push({ n: 1, imp: r.importo_cents, min: g, max, mese, dal: r.scadenza, al: r.scadenza })
  }
  if (!serie.length || serie.length > 3) return null
  return serie.map(s => ({
    n: s.n, importoCents: s.imp, dal: s.dal, al: s.al,
    giorno: giorni.find(g => g >= s.min && g <= s.max) ?? s.min,
  }))
}

/** Dato mancante o sbagliato della Scheda: si corregge prima di salvare. null = a posto. */
export function erroreVendita(d: DatiVendita, rate: Rata[], restoCents: number): string | null {
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(d.telaio)) return 'telaio del veicolo mancante o non di 17 caratteri (contratto di vendita)'
  if (!ISO.test(d.immatricolazione)) return 'manca la prima immatricolazione (contratto di vendita)'
  if (!/^\d+$/.test(d.km)) return 'mancano i km alla consegna (contratto di vendita)'
  if (d.anticipoCents > 0 && !ISO.test(d.anticipoData)) return 'manca la data dell\'anticipo (contratto di vendita)'
  if (d.riscattoCents > 0) {
    if (!ISO.test(d.riscattoData)) return 'manca la data del riscatto finale'
    if (rate.some(r => r.scadenza >= d.riscattoData)) return 'il riscatto finale deve cadere dopo l\'ultima rata'
  }
  const somma = rate.reduce((s, r) => s + r.importo_cents, 0) + d.riscattoCents
  if (somma !== restoCents) return 'anticipo + rate + riscatto non fanno il totale della prenotazione'
  return null
}

/** Piano che il modello di vendita non sa descrivere: il contratto non parte, il resto si'. */
export function venditaNonPossibile(p: { conIban: boolean; rate: Rata[]; giorni: number[] }): string | null {
  if (p.conIban) return 'il modello prevede solo l\'addebito su carta, qui c\'e\' un IBAN'
  if (p.rate.length && !serieRate(p.rate, p.giorni)) return 'il modello prevede rate mensili, al massimo tre serie diverse'
  return null
}
