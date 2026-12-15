// PAGAMENTO A RATE (11/12/2026) — cosa succede quando una rata e' pagata,
// da carta (rate-prelievo-cron) o da link (nexi-payment-callback).
// Vedi src/utils/pianoRate.ts e la migrazione 20261211_booking_rate.sql.
import type { SupabaseClient } from '@supabase/supabase-js'
import { pianiSuConto } from '../../../src/utils/ibanRate'

const BASE_URL = () => process.env.URL || 'https://platform.dr7ai.com'

export interface RataRiga {
  id: string
  booking_id: string
  numero: number
  scadenza: string
  importo_cents: number
  stato: string
}

/**
 * Segna la rata pagata e, solo se QUESTA chiamata l'ha segnata (mai due
 * volte), aggiorna l'importo pagato della prenotazione e fa la fattura della
 * sola rata. Ritorna false se la rata era gia' pagata o annullata.
 */
export async function registraRataPagata(
  supabase: SupabaseClient,
  rataId: string,
  p: { orderId: string | null; con: 'carta' | 'link' | 'iban' },
): Promise<boolean> {
  const adesso = new Date().toISOString()
  const { data: segnate, error } = await supabase
    .from('booking_rate')
    .update({ stato: 'pagata', pagata_at: adesso, pagata_con: p.con, nexi_order_id: p.orderId, in_lavorazione_at: null })
    .eq('id', rataId)
    .in('stato', ['da_pagare', 'in_lavorazione'])
    .select('id, booking_id, numero, scadenza, importo_cents, stato')
  if (error) throw error
  const rata = (segnate || [])[0] as RataRiga | undefined
  if (!rata) return false

  const { data: b } = await supabase
    .from('bookings')
    .select('id, price_total, amount_paid, booking_details')
    .eq('id', rata.booking_id)
    .maybeSingle()
  if (b) {
    const d = (b.booking_details || {}) as Record<string, unknown>
    // amount_paid (colonna) e booking_details.amountPaid devono restare uguali:
    // si parte dal piu' alto dei due, come gli altri incassi parziali.
    const prima = Math.max(Number(b.amount_paid) || 0, Number(d.amountPaid ?? d.amount_paid ?? 0) || 0)
    const pagato = prima + rata.importo_cents
    const saldato = b.price_total ? pagato >= Number(b.price_total) - 1 : false
    const storico = Array.isArray(d.rate_pagate) ? d.rate_pagate : []
    await supabase.from('bookings').update({
      amount_paid: pagato,
      payment_status: saldato ? 'paid' : 'partial',
      booking_details: {
        ...d,
        amountPaid: pagato,
        rate_pagate: [...storico, { rata_id: rata.id, numero: rata.numero, amount_cents: rata.importo_cents, paid_at: adesso, con: p.con, nexi_order_id: p.orderId }],
      },
    }).eq('id', b.id)
  }

  // Fattura della sola rata: fattura PARZIALE della prenotazione (etichetta
  // acconto / saldo; mai oltre il residuo da fatturare, quindi niente doppia
  // fattura se la prenotazione era gia' fatturata per intero).
  try {
    const res = await fetch(`${BASE_URL()}/.netlify/functions/generate-invoice-from-booking`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.ADMIN_API_TOKEN || ''}` },
      body: JSON.stringify({
        bookingId: rata.booking_id,
        includeIVA: true,
        importoParziale: rata.importo_cents / 100,
        idempotencyKey: `rata:${rata.id}`,
      }),
    })
    if (!res.ok) console.error(`[rate] fattura rata ${rata.id} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
  } catch (e) {
    console.error(`[rate] fattura rata ${rata.id} non generata:`, e)
  }
  return true
}

/**
 * 11/12/2026 (direzione): il piano a rate puo' nascere senza carta (cliente
 * nuovo, nessuna carta salvata). La carta che il cliente registra pagando con
 * il link di DR7 (acconto o una rata) diventa la carta delle rate ancora senza
 * carta: e' quella che l'Autorizzazione all'addebito (Mod. SDD-01, parte B)
 * autorizza. Le rate che hanno gia' una carta non si toccano.
 * Ritorna quante rate hanno ricevuto la carta.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function collegaCartaAlleRate(supabase: any, bookingId: string, contractId: string, etichetta?: string): Promise<number> {
  if (!bookingId || !contractId) return 0
  // 15/12/2026: piano su IBAN = la carta dell'acconto non va sulle rate.
  const { data: attivi } = await supabase.from('booking_rate_piani').select('id').eq('booking_id', bookingId).eq('stato', 'attivo')
  try {
    if ((await pianiSuConto(supabase, (attivi || []).map((p: { id: string }) => p.id))).size) return 0
  } catch (e) {
    // Siamo dentro la conferma di un pagamento: non la si fa fallire.
    console.error('[rate] piani su IBAN non letti, carta non collegata alle rate:', (e as { message?: string })?.message || e)
    return 0
  }
  const { data, error } = await supabase.from('booking_rate')
    .update({ contract_id: contractId })
    .eq('booking_id', bookingId).eq('stato', 'da_pagare').is('contract_id', null)
    .select('id')
  if (error) {
    // Tabella non ancora creata: nulla da fare.
    console.warn('[rate] carta non collegata alle rate:', error.message)
    return 0
  }
  const n = (data || []).length
  if (n > 0) {
    await supabase.from('booking_rate_piani')
      .update({ contract_id: contractId, ...(etichetta ? { carta_etichetta: etichetta } : {}) })
      .eq('booking_id', bookingId).eq('stato', 'attivo').is('contract_id', null)
      .then(() => undefined, () => undefined)
    console.log(`[rate] carta ${contractId} collegata a ${n} rate della prenotazione ${bookingId}`)
  }
  return n
}

/**
 * 11/12/2026: cambio carta di un piano a rate (rate-cambia-carta e callback
 * della verifica a 0 euro). La carta nuova va sul piano e su tutte le rate
 * NON ancora pagate; le pagate (e quelle con addebito in corso) non si
 * toccano. carta_esito resta: un 'esito sconosciuto' deve continuare a
 * fermare il cron (possibile doppio addebito).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function applicaCartaAlPiano(supabase: any, pianoId: string, contractId: string, etichetta: string | null): Promise<void> {
  const piani = await pianiDellaPratica(supabase, pianoId)
  const { error: eR } = await supabase.from('booking_rate')
    .update({ contract_id: contractId })
    .in('piano_id', piani).eq('stato', 'da_pagare')
  if (eR) throw new Error('Rate non aggiornate: ' + eR.message)
  const { error: eP } = await supabase.from('booking_rate_piani')
    .update({ contract_id: contractId, carta_etichetta: etichetta })
    .in('id', piani)
  if (eP) throw new Error('Piano non aggiornato: ' + eP.message)
}

/**
 * 11/12/2026 (direzione): una pratica per cliente, quindi la carta cambia su
 * TUTTI i piani attivi dello stesso cliente. Senza cliente sul piano (o prima
 * della migrazione 20261214) resta il solo piano indicato.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function pianiDellaPratica(supabase: any, pianoId: string): Promise<string[]> {
  const { data: p, error } = await supabase.from('booking_rate_piani').select('customer_id').eq('id', pianoId).maybeSingle()
  if (error || !p?.customer_id) return [pianoId]
  const { data: tutti } = await supabase.from('booking_rate_piani').select('id')
    .eq('customer_id', p.customer_id).eq('stato', 'attivo')
  const ids = (tutti || []).map((x: { id: string }) => x.id)
  // 15/12/2026: i piani su IBAN non ricevono la carta degli altri.
  const suConto = await pianiSuConto(supabase, ids)
  const suCarta = ids.filter((id: string) => !suConto.has(id))
  return suCarta.includes(pianoId) ? suCarta : [pianoId, ...suCarta]
}

/**
 * 11/12/2026 (direzione): carta delle rate cambiata = WhatsApp al cliente
 * "carta cambiata con successo" (messaggio Pro rata_carta_aggiornata,
 * modificabile in Messaggi di Sistema Pro). Telefono dalla prenotazione del
 * piano. Non blocca mai: un WhatsApp non partito non annulla il cambio.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function avvisaCartaAggiornata(supabase: any, pianoId: string, etichetta: string | null): Promise<void> {
  try {
    const { data: piano } = await supabase.from('booking_rate_piani').select('booking_id, riferimento_mandato').eq('id', pianoId).maybeSingle()
    if (!piano) return
    const { data: b } = await supabase.from('bookings').select('id, customer_name, customer_phone, service_type, booking_details').eq('id', piano.booking_id).maybeSingle()
    const telefono = b?.customer_phone || b?.booking_details?.customer?.phone
    if (!b || !telefono) return
    const nome = b.customer_name || b.booking_details?.customer?.fullName || 'Cliente'
    const base = process.env.URL || 'https://platform.dr7ai.com'
    await fetch(`${base}/.netlify/functions/send-whatsapp-notification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customPhone: telefono,
        booking: { id: b.id, service_type: b.service_type || 'car_rental' },
        templateKey: 'rata_carta_aggiornata',
        templateVars: {
          '{customer_name}': nome,
          '{nome}': String(nome).split(' ')[0] || 'Cliente',
          '{carta}': etichetta || '',
          '{riferimento}': piano.riferimento_mandato,
        },
      }),
    })
  } catch (e) {
    console.warn('[rate] WhatsApp carta aggiornata non inviato:', e)
  }
}
