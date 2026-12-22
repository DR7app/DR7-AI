// 22/12/2026 (direzione, audio 22/12 19:36): acconti ricorrenti dei dipendenti
// (Acconti > Acconti ricorrenti). Il calendario delle rate e' qui, usato sia
// dallo schermo (anteprima) sia dal cron acconti-ricorrenti-cron: le date
// devono essere le stesse nei due punti.
//
// La rata N si calcola sempre dalla data di inizio (non dalla rata prima):
// un piano mensile che parte il 31/01 cade il 28/02, poi di nuovo il 31/03.

export type FrequenzaAcconto = 'settimanale' | 'bisettimanale' | 'mensile' | 'annuale'
export type MetodoAcconto = 'busta_paga' | 'carta'
export type StatoAcconto = 'in_attesa' | 'attivo' | 'in_pausa' | 'concluso' | 'annullato'

export const ETICHETTA_FREQUENZA: Record<FrequenzaAcconto, string> = {
  settimanale: 'Ogni settimana',
  bisettimanale: 'Ogni 2 settimane',
  mensile: 'Ogni mese',
  annuale: 'Ogni anno',
}
export const ETICHETTA_METODO: Record<MetodoAcconto, string> = {
  busta_paga: 'Trattenuta in busta paga',
  carta: 'Addebito sulla carta',
}
export const ETICHETTA_STATO: Record<StatoAcconto, string> = {
  in_attesa: 'In attesa di firma / carta',
  attivo: 'Attivo',
  in_pausa: 'In pausa',
  concluso: 'Concluso',
  annullato: 'Annullato',
}

export interface PianoAccontoRicorrente {
  id: string
  operatore_id: string
  operatore_nome: string | null
  importo_cents: number
  frequenza: FrequenzaAcconto
  data_inizio: string
  numero_rate: number
  rate_fatte: number
  prossima_data: string | null
  causale: string
  metodo: MetodoAcconto
  cliente_id: string | null
  contract_id: string | null
  carta_label: string | null
  stato: StatoAcconto
  ultimo_esito: string | null
  ultimo_tentativo: string | null
  creato_il: string
  // 22/12/2026 (audio 22:50): autorizzazione all'addebito e link della carta.
  riferimento?: string | null
  documento_url?: string | null
  firma_request_id?: string | null
  firma_inviata_at?: string | null
  firmato_il?: string | null
  link_carta_inviato_at?: string | null
  errore_avvio?: string | null
}

const giorniNelMese = (anno: number, mese0: number) => new Date(Date.UTC(anno, mese0 + 1, 0)).getUTCDate()

/** Data (YYYY-MM-DD) della rata `numero` (da 1). */
export function dataRata(inizio: string, frequenza: FrequenzaAcconto, numero: number): string {
  const [a, m, g] = inizio.slice(0, 10).split('-').map(Number)
  const n = Math.max(1, Math.floor(numero)) - 1
  if (frequenza === 'settimanale' || frequenza === 'bisettimanale') {
    const passo = frequenza === 'settimanale' ? 7 : 14
    return new Date(Date.UTC(a, m - 1, g + n * passo)).toISOString().slice(0, 10)
  }
  const mesi = frequenza === 'mensile' ? n : n * 12
  const totale = (m - 1) + mesi
  const anno = a + Math.floor(totale / 12)
  const mese0 = ((totale % 12) + 12) % 12
  const giorno = Math.min(g, giorniNelMese(anno, mese0))
  return new Date(Date.UTC(anno, mese0, giorno)).toISOString().slice(0, 10)
}

/** Le prime `quante` date del piano, per l'anteprima nel modulo. */
export function calendarioRate(inizio: string, frequenza: FrequenzaAcconto, numeroRate: number, quante = 4): string[] {
  const out: string[] = []
  for (let i = 1; i <= Math.min(numeroRate, quante); i++) out.push(dataRata(inizio, frequenza, i))
  return out
}

/** Testo del messaggio al dipendente: sostituisce le variabili del modello. */
export function testoAccontoRicorrente(modello: string, v: {
  nome: string; importoCents: number; rata: number; totaleRate: number; causale: string
}): string {
  const valori: Record<string, string> = {
    '{nome}': v.nome,
    '{importo}': (v.importoCents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    '{rata}': String(v.rata),
    '{totale_rate}': String(v.totaleRate),
    '{causale}': v.causale,
    '{restano}': String(Math.max(0, v.totaleRate - v.rata)),
  }
  return Object.entries(valori).reduce((t, [k, val]) => t.split(k).join(val), modello)
}
