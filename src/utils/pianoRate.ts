/**
 * PAGAMENTO A RATE — 11/12/2026 (direzione).
 *
 * Una prenotazione puo' avere un piano di rate: acconto pagato subito, il
 * resto in rate di importo fisso (es. 7.000 EUR, 1.500 EUR il 7 di ogni mese).
 * Il giorno della rata il server addebita la carta Nexi salvata del cliente;
 * se l'addebito non passa (o non c'e' carta) parte il link di pagamento,
 * rinnovato ogni giorno finche' la rata non e' pagata. Pagata = fattura.
 *
 * Qui solo calcoli puri, condivisi da gestionale e funzioni Netlify:
 *  - le regole della Centralina Pro (centralina_pro_config.config.rate, riga 'main');
 *  - il calendario delle rate.
 */

export const RATE_CONFIG_KEY = 'rate'

export interface ConfigRate {
  /** Spento = nessun addebito e nessun link automatico (le rate restano). */
  attivo: boolean
  /** Ora (Europe/Rome, 0-23) da cui parte l'addebito del giorno. */
  ora_prelievo: number
  /** Validita' del link di pagamento quando la carta non passa; poi se ne manda uno nuovo. */
  giorni_validita_link: number
  /** Giorni di ritardo dopo i quali si apre l'allarme staff. */
  giorni_allarme: number
  /** Numero massimo di rate in un piano. */
  max_rate: number
}

export const CONFIG_RATE_DEFAULT: ConfigRate = {
  attivo: true,
  ora_prelievo: 9,
  giorni_validita_link: 1,
  giorni_allarme: 3,
  max_rate: 36,
}

const intero = (v: unknown, min: number, max: number, def: number) => {
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : def
}

export function normalizzaConfigRate(raw: unknown): ConfigRate {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    attivo: typeof r.attivo === 'boolean' ? r.attivo : CONFIG_RATE_DEFAULT.attivo,
    ora_prelievo: intero(r.ora_prelievo, 0, 23, CONFIG_RATE_DEFAULT.ora_prelievo),
    giorni_validita_link: intero(r.giorni_validita_link, 1, 30, CONFIG_RATE_DEFAULT.giorni_validita_link),
    giorni_allarme: intero(r.giorni_allarme, 1, 60, CONFIG_RATE_DEFAULT.giorni_allarme),
    max_rate: intero(r.max_rate, 1, 120, CONFIG_RATE_DEFAULT.max_rate),
  }
}

export type Frequenza = 'giornaliero' | 'settimanale' | 'bisettimanale' | 'due_volte_mese' | 'mensile'

export const ETICHETTE_FREQUENZA: Record<Frequenza, string> = {
  giornaliero: 'Ogni giorno',
  settimanale: 'Ogni settimana',
  bisettimanale: 'Ogni 2 settimane',
  due_volte_mese: 'Due volte al mese',
  mensile: 'Ogni mese',
}

export const GIORNI_SETTIMANA = ['Lunedi', 'Martedi', 'Mercoledi', 'Giovedi', 'Venerdi', 'Sabato', 'Domenica']

export interface RataCalcolata { numero: number; scadenza: string; importo_cents: number }

/** 'YYYY-MM-DD' di oggi a Roma. */
export function oggiRoma(adesso: Date = new Date()): string {
  return adesso.toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
}

/** Ora (0-23) adesso a Roma. */
export function oraRoma(adesso: Date = new Date()): number {
  return Number(adesso.toLocaleString('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hour12: false })) % 24
}

const isoData = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
const giorniNelMese = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()

/**
 * Calendario delle rate.
 *  - resto: quanto resta da pagare (centesimi);
 *  - rata: importo di ogni rata (centesimi). L'ultima prende il resto;
 *  - mensile: `giorno` = giorno del mese (1-31; nei mesi corti, l'ultimo giorno);
 *  - settimanale / bisettimanale: `giorno` = giorno della settimana (1 = lunedi ... 7 = domenica);
 *  - giornaliero: ogni giorno a partire da `inizio` (`giorno` ignorato);
 *  - due_volte_mese: `giorno` e `giorno2` = i due giorni del mese (es. 1 e 15);
 *  - inizio: prima data possibile (YYYY-MM-DD), compresa.
 */
export function calcolaPianoRate(p: {
  restoCents: number
  rataCents: number
  frequenza: Frequenza
  giorno: number
  /** Solo due_volte_mese: il secondo giorno del mese. */
  giorno2?: number
  inizio: string
}): RataCalcolata[] {
  const resto = Math.round(p.restoCents)
  const rata = Math.round(p.rataCents)
  if (!(resto > 0) || !(rata > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(p.inizio)) return []
  const n = Math.ceil(resto / rata)
  if (n > 500) return []
  const date = dateRate({ ...p, n })

  return date.map((scadenza, i) => ({
    numero: i + 1,
    scadenza,
    importo_cents: i < n - 1 ? rata : resto - rata * (n - 1),
  }))
}

/** Le prime `n` date del calendario (stesse regole di calcolaPianoRate). */
export function dateRate(p: { n: number; frequenza: Frequenza; giorno: number; giorno2?: number; inizio: string }): string[] {
  const n = Math.round(p.n)
  if (!(n > 0) || n > 500 || !/^\d{4}-\d{2}-\d{2}$/.test(p.inizio)) return []
  const [y0, m0, d0] = p.inizio.split('-').map(Number)
  const date: string[] = []

  if (p.frequenza === 'mensile') {
    const g = Math.min(Math.max(1, Math.round(p.giorno)), 31)
    let y = y0, m = m0
    if (Math.min(g, giorniNelMese(y, m)) < d0) { m++; if (m > 12) { m = 1; y++ } }
    while (date.length < n) {
      date.push(isoData(y, m, Math.min(g, giorniNelMese(y, m))))
      m++; if (m > 12) { m = 1; y++ }
    }
  } else if (p.frequenza === 'due_volte_mese') {
    // 11/12/2026 (direzione): "due volte al mese" = due giorni fissi, es. 1 e 15.
    const giorni = [p.giorno, p.giorno2 ?? 15]
      .map(g => Math.min(Math.max(1, Math.round(Number(g) || 1)), 31))
      .sort((a, b) => a - b)
    let y = y0, m = m0
    while (date.length < n) {
      const visti = new Set<string>()
      for (const g of giorni) {
        const d = isoData(y, m, Math.min(g, giorniNelMese(y, m)))
        if (d >= p.inizio && !visti.has(d) && date.length < n) { date.push(d); visti.add(d) }
      }
      m++; if (m > 12) { m = 1; y++ }
    }
  } else if (p.frequenza === 'giornaliero') {
    const t = new Date(Date.UTC(y0, m0 - 1, d0))
    while (date.length < n) {
      date.push(isoData(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()))
      t.setUTCDate(t.getUTCDate() + 1)
    }
  } else {
    const g = Math.min(Math.max(1, Math.round(p.giorno)), 7)
    const t = new Date(Date.UTC(y0, m0 - 1, d0))
    const dow = ((t.getUTCDay() + 6) % 7) + 1 // 1 = lunedi
    t.setUTCDate(t.getUTCDate() + ((g - dow + 7) % 7))
    const passo = p.frequenza === 'settimanale' ? 7 : 14
    while (date.length < n) {
      date.push(isoData(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()))
      t.setUTCDate(t.getUTCDate() + passo)
    }
  }
  return date
}

export interface GruppoRate {
  /** Quante rate; vuoto/0 sull'ULTIMO gruppo = "fino al resto" (l'ultima prende quel che manca). */
  n: number | null
  importoCents: number
}

/**
 * 11/12/2026 (direzione): rate a gruppi, es. 5 rate da 500 e poi 4 da 280.
 * I gruppi si susseguono sullo stesso calendario. Se l'ultimo gruppo non ha
 * il numero, copre quel che resta di `restoCents` (l'ultima rata prende il
 * resto). Il totale dei gruppi espliciti puo' differire da restoCents: lo
 * segnala la schermata, non si blocca.
 */
export function calcolaPianoAGruppi(p: {
  gruppi: GruppoRate[]
  restoCents: number
  frequenza: Frequenza
  giorno: number
  giorno2?: number
  inizio: string
}): RataCalcolata[] {
  const importi: number[] = []
  p.gruppi.forEach((g, i) => {
    const imp = Math.round(g.importoCents)
    if (!(imp > 0)) return
    const ultimo = i === p.gruppi.length - 1
    if (g.n && g.n > 0) {
      for (let k = 0; k < Math.round(g.n) && importi.length <= 500; k++) importi.push(imp)
    } else if (ultimo) {
      let resta = Math.round(p.restoCents) - importi.reduce((s, x) => s + x, 0)
      while (resta > 0 && importi.length <= 500) { importi.push(Math.min(imp, resta)); resta -= imp }
    }
  })
  if (!importi.length || importi.length > 500) return []
  const date = dateRate({ n: importi.length, frequenza: p.frequenza, giorno: p.giorno, giorno2: p.giorno2, inizio: p.inizio })
  return date.map((scadenza, i) => ({ numero: i + 1, scadenza, importo_cents: importi[i] }))
}

/** Giorno dopo (YYYY-MM-DD). */
export function giornoDopo(d: string): string {
  const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + 1))
  return isoData(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())
}

/** Giorni interi tra due date YYYY-MM-DD (b - a). */
export function giorniTra(a: string, b: string): number {
  const ms = Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))
  return Math.round(ms / 86_400_000)
}
