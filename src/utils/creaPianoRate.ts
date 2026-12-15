/**
 * PAGAMENTO A RATE — crea il piano e manda il contratto in firma (11/12/2026).
 *
 * Usato da PianoRateBox (prenotazione gia' salvata) e da ReservationsTab
 * (piano scelto mentre si crea la prenotazione: si crea subito dopo il
 * salvataggio, quando c'e' l'id).
 *
 *  1. riga in booking_rate_piani (numero pratica 1, 2, 3... e riferimento del
 *     mandato DR7-MIT-000001 li da' il database);
 *  2. le rate in booking_rate, legate al piano;
 *  3. mandato-rate-init: compila l'Autorizzazione all'addebito automatico
 *     (Mod. SDD-01 rev. 4, parte B carta) e la manda in firma con DR7 Trust;
 *  4. i dati della vendita in booking_details.vendita_rate. Il contratto di
 *     vendita lo manda chi chiama, DOPO il contratto di noleggio di cui
 *     riporta il numero (inviaContrattoVendita).
 *
 * Se la tabella dei piani non c'e' ancora (migrazione 20261212 non eseguita)
 * le rate si creano lo stesso, senza contratto: lo dice `avviso`.
 */
import { supabase } from '../supabaseClient'
import { authFetch } from './authFetch'
import { colonnaAssente, colonneIban, erroreIban, type DatiIban } from './ibanRate'
import { metodoConRate } from './paymentMethodMatchers'
import type { Frequenza, RataCalcolata } from './pianoRate'
import type { DatiVendita, VenditaSalvata } from './venditaRate'

export interface BozzaPianoRate {
  rataCents: number
  frequenza: Frequenza
  giorno: number
  giorno2: number | null
  contractId: string | null
  cartaEtichetta: string | null
  /** Nessuna carta: dopo il contratto parte al cliente il link di verifica a 0 euro. */
  nuovaCarta?: boolean
  /** Addebito su conto (SEPA) al posto della carta. */
  iban?: DatiIban | null
  /** Compreso, in fondo, l'eventuale riscatto finale. */
  rate: RataCalcolata[]
  /** Contratto di vendita; null = non previsto per questo mezzo o questo piano. */
  vendita?: DatiVendita | null
  /** Dato da correggere prima di salvare. */
  problema?: string | null
}

export interface EsitoPianoRate {
  pianoId: string | null
  nRate: number
  pratica: number | null
  firmaInviata: boolean
  linkCartaInviato: boolean
  avviso: string | null
  /** C'e' un contratto di vendita da mandare dopo quello di noleggio. */
  vendita: boolean
}

export async function creaPianoRate(bookingId: string, bozza: BozzaPianoRate, numeroDa = 0): Promise<EsitoPianoRate> {
  if (!bozza.rate.length) throw new Error('Nessuna rata da creare')
  const problemaIban = bozza.iban ? erroreIban(bozza.iban) : null
  if (problemaIban) throw new Error(problemaIban)
  const { data: utente } = await supabase.auth.getUser()
  const creatoDa = utente?.user?.email || null

  let pianoId: string | null = null
  let pratica: number | null = null
  let avviso: string | null = null

  // 11/12/2026 (direzione): UNA pratica per cliente. Il cliente e' quello della
  // prenotazione (mai per nome o email): se ha gia' una pratica, il piano nuovo
  // prende lo stesso numero; se no il database da' il prossimo.
  const { data: pren } = await supabase.from('bookings').select('booking_details, payment_method').eq('id', bookingId).maybeSingle()
  const bd = (pren?.booking_details || {}) as Record<string, any>
  const idCliente = String(bd.customer?.customerId || bd.customer?.id || bd.customer_id || '')
  const customerId = /^[0-9a-f-]{36}$/i.test(idCliente) ? idCliente : null
  let numeroEsistente: number | null = null
  let colonnaCliente = true
  if (customerId) {
    const { data: gia, error: eGia } = await supabase.from('booking_rate_piani')
      .select('numero_pratica').eq('customer_id', customerId).order('numero_pratica').limit(1)
    if (eGia) colonnaCliente = false // migrazione 20261214 non ancora eseguita
    else if (gia?.[0]) numeroEsistente = Number(gia[0].numero_pratica)
  }

  const { data: piano, error: ePiano } = await supabase.from('booking_rate_piani').insert({
    ...(colonnaCliente && customerId ? { customer_id: customerId } : {}),
    ...(numeroEsistente ? { numero_pratica: numeroEsistente } : {}),
    booking_id: bookingId,
    frequenza: bozza.frequenza,
    giorno: bozza.giorno,
    giorno2: bozza.frequenza === 'due_volte_mese' ? bozza.giorno2 : null,
    rata_cents: bozza.rataCents,
    n_rate: bozza.rate.length,
    totale_cents: bozza.rate.reduce((s, r) => s + r.importo_cents, 0),
    prima_rata: bozza.rate[0].scadenza,
    ultima_rata: bozza.rate[bozza.rate.length - 1].scadenza,
    contract_id: bozza.contractId,
    carta_etichetta: bozza.cartaEtichetta,
    creato_da: creatoDa,
    ...(bozza.iban ? colonneIban(bozza.iban) : {}),
  }).select('id, numero_pratica').single()
  // Senza il piano non si saprebbe che le rate sono su IBAN: partirebbero i link. Ci si ferma.
  if (ePiano && bozza.iban) {
    throw new Error(colonnaAssente(ePiano) ? 'per l\'IBAN manca lo script SQL 20261215_rate_iban su Supabase' : ePiano.message)
  }
  if (ePiano) {
    console.warn('[rate] piano non creato (migrazione 20261212_booking_rate_piani?):', ePiano.message)
    avviso = 'Contratto delle rate non generato: manca la tabella dei piani (eseguire lo script SQL 20261212_booking_rate_piani).'
  } else {
    pianoId = piano.id
    pratica = Number(piano.numero_pratica)
  }

  const { error: eRate } = await supabase.from('booking_rate').insert(bozza.rate.map(r => ({
    booking_id: bookingId,
    numero: numeroDa + r.numero,
    scadenza: r.scadenza,
    importo_cents: r.importo_cents,
    contract_id: bozza.contractId,
    creato_da: creatoDa,
    ...(pianoId ? { piano_id: pianoId } : {}),
  })))
  if (eRate) {
    if (pianoId) await supabase.from('booking_rate_piani').delete().eq('id', pianoId)
    throw eRate
  }

  // Con le rate il metodo e' "A rate": niente piu' link per il totale.
  let vendita = false
  if (bozza.vendita && pianoId) {
    const dati: VenditaSalvata = {
      ...bozza.vendita, pianoId,
      numeroRiscatto: bozza.vendita.riscattoCents > 0 ? numeroDa + bozza.rate[bozza.rate.length - 1].numero : null,
    }
    const { error: eVendita } = await supabase.from('bookings').update({ booking_details: { ...bd, vendita_rate: dati } }).eq('id', bookingId)
    vendita = !eVendita
    if (eVendita) avviso = `Contratto di vendita non preparato: ${eVendita.message}`
  }

  const metodo = metodoConRate(pren?.payment_method)
  if (pren && metodo !== pren.payment_method) {
    const { error: eMetodo } = await supabase.from('bookings').update({ payment_method: metodo }).eq('id', bookingId)
    if (eMetodo) console.warn('[rate] metodo di pagamento non aggiornato:', eMetodo.message)
  }

  let firmaInviata = false
  let linkCartaInviato = false
  if (pianoId) {
    const esito = await inviaContrattoRate(pianoId)
    firmaInviata = esito.ok
    if (!esito.ok) avviso = (avviso ? avviso + ' ' : '') + `Rate create, ma il contratto delle rate non e' partito: ${esito.errore}`
    // Prima il contratto, poi il link per la carta (verifica a 0 euro).
    if (bozza.nuovaCarta) {
      const link = await chiediNuovaCarta(pianoId)
      linkCartaInviato = link.ok && !!link.inviato
      if (!link.ok) avviso = (avviso ? avviso + ' ' : '') + `Link per la carta non creato: ${link.errore}. Usa "Cambia carta".`
      else if (!link.inviato) avviso = (avviso ? avviso + ' ' : '') + 'Link per la carta creato ma WhatsApp non partito: copialo da "Cambia carta".'
    }
  }
  return { pianoId, nRate: bozza.rate.length, pratica, firmaInviata, linkCartaInviato, avviso, vendita }
}

/** Compila il contratto del piano; invia=true lo manda anche in firma (DR7 Trust). */
export async function inviaContrattoRate(pianoId: string, invia = true): Promise<{ ok: boolean; documentoUrl?: string; errore?: string }> {
  try {
    const res = await authFetch('/.netlify/functions/mandato-rate-init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pianoId, invia }),
    })
    const out = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, errore: out.error || `HTTP ${res.status}` }
    return { ok: true, documentoUrl: out.documentoUrl }
  } catch (e) {
    return { ok: false, errore: (e as Error).message || 'errore di rete' }
  }
}

/** Compila il contratto di vendita (numero del noleggio compreso); invia=true lo manda in firma a cliente e garanti. */
export async function inviaContrattoVendita(bookingId: string, invia = true): Promise<{ ok: boolean; documentoUrl?: string; avviso?: string | null; errore?: string }> {
  try {
    const res = await authFetch('/.netlify/functions/vendita-rate-init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookingId, invia }),
    })
    const out = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, errore: out.error || `HTTP ${res.status}` }
    return { ok: true, documentoUrl: out.documentoUrl, avviso: out.avviso }
  } catch (e) {
    return { ok: false, errore: (e as Error).message || 'errore di rete' }
  }
}

/** Link di verifica a 0 euro per la carta delle rate (rate-cambia-carta). */
export async function chiediNuovaCarta(pianoId: string): Promise<{ ok: boolean; inviato?: boolean; errore?: string }> {
  try {
    const res = await authFetch('/.netlify/functions/rate-cambia-carta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pianoId, nuovaCarta: true }),
    })
    const out = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, errore: out.error || `HTTP ${res.status}` }
    return { ok: true, inviato: !!out.inviato }
  } catch (e) {
    return { ok: false, errore: (e as Error).message || 'errore di rete' }
  }
}
