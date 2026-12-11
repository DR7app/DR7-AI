// PAGAMENTO A RATE (11/12/2026) — cosa succede quando una rata e' pagata,
// da carta (rate-prelievo-cron) o da link (nexi-payment-callback).
// Vedi src/utils/pianoRate.ts e la migrazione 20261211_booking_rate.sql.
import type { SupabaseClient } from '@supabase/supabase-js'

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
  p: { orderId: string; con: 'carta' | 'link' },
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
