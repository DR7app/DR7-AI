/**
 * LIBRETTO del veicolo lasciato in cauzione (15/12/2026, direzione): i dati
 * letti dalla foto (netlify/functions/extract-libretto) ripuliti per il modulo
 * della prenotazione. Quello che non si legge resta vuoto, mai inventato.
 */
export interface DatiLibretto {
  targa: string
  marca: string
  modello: string
  /** Anno di prima immatricolazione (campo B), '' se non letto. */
  anno: string
  intestatario: {
    nome: string; cognome: string; codiceFiscale: string
    indirizzo: string; cap: string; citta: string; provincia: string
    dataNascita: string; luogoNascita: string; provinciaNascita: string
  }
}

const testo = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim() : '')
const codice = (v: unknown) => testo(v).toUpperCase().replace(/[^A-Z0-9]/g, '')
const provincia = (v: unknown) => { const p = codice(v); return /^[A-Z]{2}$/.test(p) ? p : '' }

export function normalizzaLibretto(grezzo: unknown): DatiLibretto {
  const g = (grezzo && typeof grezzo === 'object' ? grezzo : {}) as Record<string, unknown>
  const cf = codice(g.codice_fiscale)
  const nascita = testo(g.data_nascita)
  const cap = testo(g.cap)
  return {
    targa: codice(g.targa),
    marca: testo(g.marca),
    modello: testo(g.modello),
    anno: testo(g.prima_immatricolazione).match(/(19|20)\d{2}/)?.[0] || '',
    intestatario: {
      nome: testo(g.nome), cognome: testo(g.cognome),
      codiceFiscale: /^([A-Z0-9]{16}|\d{11})$/.test(cf) ? cf : '',
      indirizzo: testo(g.indirizzo), cap: /^\d{5}$/.test(cap) ? cap : '', citta: testo(g.citta), provincia: provincia(g.provincia),
      dataNascita: /^\d{4}-\d{2}-\d{2}$/.test(nascita) ? nascita : '',
      luogoNascita: testo(g.luogo_nascita), provinciaNascita: provincia(g.provincia_nascita),
    },
  }
}

const parole = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).sort().join(' ')

/**
 * L'intestatario e' il cliente della prenotazione? Conta il codice fiscale se
 * c'e' da tutte e due le parti, altrimenti nome e cognome. null = non si sa.
 */
export function intestatarioEIlCliente(i: DatiLibretto['intestatario'], cliente: { full_name?: string | null; codice_fiscale?: string | null } | null | undefined): boolean | null {
  if (!cliente) return null
  const cf = codice(cliente.codice_fiscale)
  if (i.codiceFiscale && cf) return i.codiceFiscale === cf
  const letto = parole(`${i.nome} ${i.cognome}`)
  const scheda = parole(cliente.full_name || '')
  return letto && scheda ? letto === scheda : null
}
