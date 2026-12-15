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
  /** Data di prima immatricolazione YYYY-MM-DD, '' se non letta per intero. */
  immatricolazione: string
  /** Campo E, '' se non sono 17 caratteri validi. */
  telaio: string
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
    immatricolazione: testo(g.prima_immatricolazione).match(/^(19|20)\d{2}-\d{2}-\d{2}$/)?.[0] || '',
    telaio: /^[A-HJ-NPR-Z0-9]{17}$/.test(codice(g.telaio)) ? codice(g.telaio) : '',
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

/**
 * Il proprietario del veicolo in cauzione e' anche un garante del contratto:
 * il modello stampa solo garante_1..3 ("Garante / Fideiussore Solidale").
 */
const CAMPI_GARANTE = {
  codice_fiscale: 'garante_codice_fiscale', sesso: 'garante_sesso', indirizzo: 'garante_indirizzo', cap: 'garante_cap',
  citta: 'garante_citta', provincia: 'garante_provincia', data_nascita: 'garante_birth_date', citta_nascita: 'garante_birth_place',
  provincia_nascita: 'garante_birth_provincia', telefono: 'garante_phone', email: 'garante_email',
} as const
type Modulo = Record<string, unknown>
const campo = (f: Modulo, k: string) => String(f[k] ?? '').trim()

export const stessoNome = (a: string, b: string) => parole(a) !== '' && parole(a) === parole(b)

/** Posto (1-3) in cui c'e' gia' un garante con questo nome, o null. */
export function postoGarante(f: Modulo, nome: string): number | null {
  for (let n = 1; n <= (Number(f.garante_count) || 0); n++) if (stessoNome(campo(f, `garante_${n}_nome_cognome`), nome)) return n
  return null
}

/**
 * Copia il proprietario nel garante `n`. Stessa persona = i campi vuoti non
 * cancellano quelli gia' presenti; persona diversa = si riscrive tutto, cosi'
 * non restano dati di un altro. Ritorna solo le differenze, null se nessuna.
 */
export function proprietarioNelGarante(f: Modulo, n: number): Record<string, string> | null {
  const nome = `${campo(f, 'garante_nome')} ${campo(f, 'garante_cognome')}`.trim()
  if (!nome) return null
  const stessa = stessoNome(nome, campo(f, `garante_${n}_nome_cognome`))
  const out: Record<string, string> = {}
  if (!stessa) out[`garante_${n}_nome_cognome`] = nome
  for (const [suffisso, origine] of Object.entries(CAMPI_GARANTE)) {
    const v = campo(f, origine)
    if ((v || !stessa) && v !== campo(f, `garante_${n}_${suffisso}`)) out[`garante_${n}_${suffisso}`] = v
  }
  return Object.keys(out).length ? out : null
}

/** Toglie il garante `n`: i successivi scalano di un posto. */
export function senzaGarante<T extends object>(modulo: T, n: number): T {
  const f = { ...modulo } as Modulo
  for (const s of ['nome_cognome', ...Object.keys(CAMPI_GARANTE)]) {
    for (let k = n; k <= 3; k++) f[`garante_${k}_${s}`] = k < 3 ? f[`garante_${k + 1}_${s}`] : ''
  }
  f.garante_count = Math.max(0, (Number(f.garante_count) || 0) - 1)
  return f as T
}
