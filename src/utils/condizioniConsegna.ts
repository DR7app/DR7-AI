/**
 * 15/12/2026 (direzione): condizioni di consegna del veicolo, scelte nella
 * prenotazione e stampate sul contratto.
 *
 *  - Quadro strumenti: casella spuntata di default. Sul contratto km e
 *    carburante riportano "Vedere quadro strumenti" e i due campi non si
 *    modificano. Tolta la spunta, si stampano i valori scritti.
 *  - Territorio consentito: il predefinito si sceglie in Centralina Pro
 *    (Sardegna finche' non si cambia).
 *
 * Condiviso da form (ReservationsTab) e contratto (generate-contract).
 */

export const VEDERE_QUADRO = 'Vedere quadro strumenti'

export type TerritorioTipo = 'sardegna' | 'italia' | 'citta' | 'regione' | 'paese'

export const TERRITORI: { value: TerritorioTipo; label: string }[] = [
  { value: 'sardegna', label: 'Tutta la Sardegna' },
  { value: 'italia', label: "Tutta l'Italia" },
  { value: 'citta', label: 'Città' },
  { value: 'regione', label: 'Regione' },
  { value: 'paese', label: 'Altro paese' },
]

export const REGIONI_ITALIA = [
  'Abruzzo', 'Basilicata', 'Calabria', 'Campania', 'Emilia-Romagna', 'Friuli-Venezia Giulia', 'Lazio', 'Liguria',
  'Lombardia', 'Marche', 'Molise', 'Piemonte', 'Puglia', 'Sardegna', 'Sicilia', 'Toscana', 'Trentino-Alto Adige',
  'Umbria', "Valle d'Aosta", 'Veneto',
]

/**
 * Le prenotazioni nate prima non avevano un territorio concordato: il
 * contratto non deve aggiungere un limite che il cliente non ha firmato.
 */
const TERRITORIO_DAL = Date.parse('2026-12-15T00:00:00+01:00')

type Dettagli = Record<string, unknown> | null | undefined
const testo = (v: unknown) => (v == null ? '' : String(v).trim())

/** Serve la precisazione (quale citta', regione, paese)? */
export const territorioConDettaglio = (tipo: string) => tipo === 'citta' || tipo === 'regione' || tipo === 'paese'

export interface Territorio { tipo: TerritorioTipo; dettaglio: string }

/** Predefinito scelto in Centralina Pro > Territorio consentito (config.territorio_consentito, riga 'main'). */
export const TERRITORIO_CONFIG_KEY = 'territorio_consentito'
export const TERRITORIO_BASE: Territorio = { tipo: 'sardegna', dettaglio: '' }

function leggi(raw: unknown): Territorio | null {
  const t = (raw || null) as { tipo?: unknown; dettaglio?: unknown } | null
  const tipo = testo(t?.tipo)
  if (!TERRITORI.some(x => x.value === tipo)) return null
  return { tipo: tipo as TerritorioTipo, dettaglio: territorioConDettaglio(tipo) ? testo(t?.dettaglio) : '' }
}

/** Valore della Centralina: assente o incompleto = tutta la Sardegna. */
export function normalizzaTerritorio(raw: unknown): Territorio {
  const t = leggi(raw)
  return !t || (territorioConDettaglio(t.tipo) && !t.dettaglio) ? TERRITORIO_BASE : t
}

export function testoTerritorio(t: Territorio): string {
  if (territorioConDettaglio(t.tipo)) return t.dettaglio
  return t.tipo === 'italia' ? "Tutta l'Italia" : 'Tutta la Sardegna'
}

/**
 * Territorio scritto sulla prenotazione; null = nessuna scelta, vale il
 * predefinito; tipo '' = prenotazione vecchia, mai concordato.
 */
export function territorioPrenotazione(bd: Dettagli, creataIl?: string | null): Territorio | { tipo: ''; dettaglio: '' } | null {
  const t = leggi(bd?.territorio_consentito)
  if (t) return t
  return creataIl && Date.parse(creataIl) < TERRITORIO_DAL ? { tipo: '', dettaglio: '' } : null
}

/** Testo del contratto. Vuoto = territorio non concordato (prenotazione vecchia). */
export function territorioContratto(bd: Dettagli, creataIl: string | null | undefined, predefinito: unknown): string {
  const t = territorioPrenotazione(bd, creataIl)
  if (t && !t.tipo) return ''
  // Precisazione mancante: vale il predefinito, mai un territorio senza limiti.
  return (t && testoTerritorio(t as Territorio)) || testoTerritorio(normalizzaTerritorio(predefinito))
}

export function quadroContratto(bd: Dettagli): { km: string; carburante: string } {
  if (bd?.vedere_quadro_strumenti !== false) return { km: VEDERE_QUADRO, carburante: VEDERE_QUADRO }
  const km = testo(bd?.km_consegna)
  return {
    km: km ? (/km/i.test(km) ? km : `${km} Km`) : VEDERE_QUADRO,
    carburante: testo(bd?.carburante_riconsegna) || VEDERE_QUADRO,
  }
}
