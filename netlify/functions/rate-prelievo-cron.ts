import { Handler, schedule } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import crypto from 'crypto'
import { conSystemControl } from './utils/systemControl'
import { registraRataPagata } from './utils/rate'
import { RATE_CONFIG_KEY, normalizzaConfigRate, oggiRoma, oraRoma, giorniTra } from '../../src/utils/pianoRate'

/**
 * PAGAMENTO A RATE — addebito delle rate (11/12/2026, direzione).
 *
 * Ogni ora, dall'ora impostata in Centralina Pro > Pagamento a rate:
 *  1. rata scaduta con carta Nexi salvata e mai tentata: addebito MIT. Passa =
 *     rata pagata + fattura (utils/rate.ts). Un solo tentativo per rata.
 *  2. carta non passata o assente: link di pagamento con il messaggio
 *     "Richiesta pagamento" (pro_richiesta_pagamento), valido N giorni;
 *     scaduto, se ne manda uno nuovo. Una rata alla volta per prenotazione:
 *     la piu' vecchia (un link nuovo sostituisce quelli in attesa).
 *  3. oltre i giorni di ritardo impostati: allarme staff (una volta).
 *
 * Doppio addebito impossibile: la rata passa a 'in_lavorazione' con un UPDATE
 * condizionato PRIMA della chiamata a Nexi; chi non vince l'update salta.
 * Prenotazione annullata = la rata non si tocca.
 */

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const NEXI_API_KEY = process.env.NEXI_API_KEY!
const NEXI_BASE_URL = 'https://xpay.nexigroup.com/api/phoenix-0.0/psp/api/v1'
const BASE_URL = () => process.env.URL || 'https://platform.dr7ai.com'
const BUDGET_MS = 20_000
// Rata rimasta 'in_lavorazione' (giro morto a meta'): dopo questo tempo torna da_pagare
// SENZA ritentare la carta (non si sa se Nexi ha addebitato): si passa al link.
const LAVORAZIONE_SCADUTA_MS = 15 * 60_000
const ANNULLATA = new Set(['cancelled', 'annullata', 'canceled'])

async function addebitaCarta(p: { contractId: string; amountCents: number; description: string; bookingId: string; email?: string; nome?: string }) {
  const orderId = `RT-${Date.now()}-${Math.floor(Math.random() * 10000)}`.slice(0, 18)
  const payload: Record<string, unknown> = {
    order: { orderId, amount: String(p.amountCents), currency: 'EUR', description: p.description },
    contractId: p.contractId,
    captureType: 'IMPLICIT',
  }
  if (p.email || p.nome) (payload.order as Record<string, unknown>).customerInfo = { cardHolderEmail: p.email || '', cardHolderName: p.nome || '' }
  let ok = false, errore = '', risposta: any = {}
  try {
    const res = await fetch(`${NEXI_BASE_URL}/orders/mit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': NEXI_API_KEY, 'Correlation-Id': crypto.randomUUID(), 'Idempotency-Key': orderId },
      body: JSON.stringify(payload),
    })
    const testo = await res.text()
    try { risposta = JSON.parse(testo) } catch { risposta = { testo } }
    const esito = risposta.operation?.operationResult || risposta.operationResult
    ok = res.ok && (esito === 'AUTHORIZED' || esito === 'EXECUTED')
    if (!ok) errore = risposta.errors?.[0]?.description || esito || `HTTP ${res.status}`
  } catch (e) {
    errore = e instanceof Error ? e.message : String(e)
  }
  await supabase.from('nexi_transactions').insert({
    order_id: orderId,
    booking_id: p.bookingId,
    amount_cents: p.amountCents,
    status: ok ? 'completed' : 'failed',
    description: p.description,
    customer_email: p.email || null,
    metadata: { type: 'mit_charge', payment_purpose: 'rata', contract_id: p.contractId, customer_name: p.nome, nexi_response: risposta },
    created_at: new Date().toISOString(),
  })
  return { ok, orderId, errore }
}

async function mandaLink(rata: any, b: any, validitaGiorni: number): Promise<string | null> {
  const importo = rata.importo_cents / 100
  const nome = b.customer_name || b.booking_details?.customer?.fullName || 'Cliente'
  const ref = String(b.id).substring(0, 8).toUpperCase()
  const res = await fetch(`${BASE_URL()}/.netlify/functions/nexi-pay-by-link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bookingId: b.id,
      amount: importo,
      customerEmail: b.customer_email || undefined,
      customerName: nome,
      description: `Rata ${rata.numero} - DR7-${ref}`,
      expirationHours: validitaGiorni * 24,
      paymentPurpose: 'rata',
      rataId: rata.id,
    }),
  })
  const link = await res.json().catch(() => ({}))
  if (!res.ok || !link.paymentUrl) {
    console.error(`[rate-prelievo] link rata ${rata.id} non creato: HTTP ${res.status} ${JSON.stringify(link).slice(0, 300)}`)
    return null
  }
  const telefono = b.customer_phone || b.booking_details?.customer?.phone
  if (telefono) {
    await fetch(`${BASE_URL()}/.netlify/functions/send-whatsapp-notification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customPhone: telefono,
        booking: { id: b.id, service_type: b.service_type || 'car_rental' },
        templateKey: 'payment_link_customer',
        templateVars: {
          '{customer_name}': nome,
          '{nome}': String(nome).split(' ')[0] || 'Cliente',
          '{booking_id}': ref,
          '{booking_ref}': ref,
          '{total}': importo.toFixed(2),
          '{amount}': importo.toFixed(2),
          '{importo}': importo.toFixed(2),
          '{payment_link}': link.paymentUrl,
          '{link}': link.paymentUrl,
          '{expiry}': validitaGiorni === 1 ? '24 ore' : `${validitaGiorni} giorni`,
        },
      }),
    }).catch(e => console.error(`[rate-prelievo] WhatsApp rata ${rata.id}:`, e))
  } else {
    console.warn(`[rate-prelievo] rata ${rata.id}: cliente senza telefono, link creato ma non inviato`)
  }
  await supabase.from('booking_rate').update({ link_url: link.paymentUrl, link_order_id: link.orderId || null }).eq('id', rata.id)
  return link.paymentUrl
}

const processHandler: Handler = async () => {
  const inizio = Date.now()

  const { data: riga } = await supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
  const cfg = normalizzaConfigRate(((riga?.config as Record<string, unknown>) || {})[RATE_CONFIG_KEY])
  if (!cfg.attivo) return { statusCode: 200, body: JSON.stringify({ skipped: 'rate_spente' }) }
  if (oraRoma() < cfg.ora_prelievo) return { statusCode: 200, body: JSON.stringify({ skipped: 'prima_dell_ora' }) }

  const oggi = oggiRoma()
  const adesso = new Date()

  // Giro morto a meta' di un addebito: la rata torna da_pagare, carta gia' "tentata".
  await supabase.from('booking_rate')
    .update({ stato: 'da_pagare', in_lavorazione_at: null, carta_esito: 'esito sconosciuto (giro interrotto): verificare su Nexi' })
    .eq('stato', 'in_lavorazione')
    .lt('in_lavorazione_at', new Date(adesso.getTime() - LAVORAZIONE_SCADUTA_MS).toISOString())

  const { data: rate, error } = await supabase
    .from('booking_rate')
    .select('*')
    .eq('stato', 'da_pagare')
    .lte('scadenza', oggi)
    .order('scadenza', { ascending: true })
    .order('numero', { ascending: true })
    .limit(200)
  if (error) {
    // Tabella non ancora creata: nulla da fare (migrazione 20261211_booking_rate).
    console.warn('[rate-prelievo] lettura rate non riuscita:', error.message)
    return { statusCode: 200, body: JSON.stringify({ skipped: 'tabella_assente_o_errore' }) }
  }

  const esiti = { pagate: 0, carte_rifiutate: 0, link: 0, allarmi: 0 }
  const prenotazioniGiaFatte = new Set<string>()

  for (const rata of rate || []) {
    if (Date.now() - inizio > BUDGET_MS) break
    // Una rata alla volta per prenotazione: la piu' vecchia.
    if (prenotazioniGiaFatte.has(rata.booking_id)) continue
    prenotazioniGiaFatte.add(rata.booking_id)

    const { data: b } = await supabase
      .from('bookings')
      .select('id, status, customer_name, customer_email, customer_phone, service_type, booking_details')
      .eq('id', rata.booking_id)
      .maybeSingle()
    if (!b || ANNULLATA.has(String(b.status || '').toLowerCase())) continue

    // 1) Carta, una volta sola.
    if (rata.contract_id && !rata.carta_tentata_at) {
      const { data: presa } = await supabase.from('booking_rate')
        .update({ stato: 'in_lavorazione', in_lavorazione_at: adesso.toISOString(), carta_tentata_at: adesso.toISOString() })
        .eq('id', rata.id).eq('stato', 'da_pagare').is('carta_tentata_at', null)
        .select('id')
      if (!presa || presa.length === 0) continue
      const ref = String(b.id).substring(0, 8).toUpperCase()
      const esito = await addebitaCarta({
        contractId: rata.contract_id,
        amountCents: rata.importo_cents,
        description: `Rata ${rata.numero} - DR7-${ref}`,
        bookingId: b.id,
        email: b.customer_email || undefined,
        nome: b.customer_name || undefined,
      })
      if (esito.ok) {
        await registraRataPagata(supabase, rata.id, { orderId: esito.orderId, con: 'carta' })
        esiti.pagate++
        continue
      }
      esiti.carte_rifiutate++
      await supabase.from('booking_rate')
        .update({ stato: 'da_pagare', in_lavorazione_at: null, carta_esito: esito.errore.slice(0, 300) })
        .eq('id', rata.id).eq('stato', 'in_lavorazione')
      rata.link_inviato_at = null
    }

    // 2) Link: nessuno ancora, oppure scaduto.
    const ultimo = rata.link_inviato_at ? new Date(rata.link_inviato_at).getTime() : 0
    const scaduto = !ultimo || adesso.getTime() - ultimo >= cfg.giorni_validita_link * 86_400_000 - 30 * 60_000
    if (scaduto) {
      let blocco = supabase.from('booking_rate').update({ link_inviato_at: adesso.toISOString() }).eq('id', rata.id).eq('stato', 'da_pagare')
      blocco = rata.link_inviato_at ? blocco.eq('link_inviato_at', rata.link_inviato_at) : blocco.is('link_inviato_at', null)
      const { data: presa } = await blocco.select('id')
      if (presa && presa.length) {
        const url = await mandaLink(rata, b, cfg.giorni_validita_link)
        if (url) esiti.link++
        // Link non creato: si riprova al prossimo giro.
        else await supabase.from('booking_rate').update({ link_inviato_at: rata.link_inviato_at || null }).eq('id', rata.id)
      }
    }

    // 3) Allarme staff, una volta.
    if (!rata.allarme_at && giorniTra(String(rata.scadenza).slice(0, 10), oggi) >= cfg.giorni_allarme) {
      const { data: presa } = await supabase.from('booking_rate')
        .update({ allarme_at: adesso.toISOString() }).eq('id', rata.id).is('allarme_at', null).select('id')
      if (presa && presa.length) {
        const ref = String(b.id).substring(0, 8).toUpperCase()
        const { error: errAllarme } = await supabase.from('alarm_events').insert({
          alarm_id: 'pag_pagamento_scadenza',
          booking_id: b.id,
          entita: `${b.customer_name || 'Cliente'} — rata ${rata.numero} — €${(rata.importo_cents / 100).toFixed(2)}`,
          priority: 'urgente',
          stato: 'aperto',
          triggered_at: adesso.toISOString(),
          nota: `Rata ${rata.numero} del ${String(rata.scadenza).slice(0, 10)} non pagata (DR7-${ref}).${rata.carta_esito ? ` Carta: ${rata.carta_esito}.` : ''} Il link viene rimandato ogni giorno.`,
        })
        if (errAllarme && errAllarme.code !== '23505') console.error('[rate-prelievo] allarme non creato:', errAllarme.message)
        esiti.allarmi++
      }
    }
  }

  console.log('[rate-prelievo]', JSON.stringify(esiti))
  return { statusCode: 200, body: JSON.stringify(esiti) }
}

export const handler = schedule('7 * * * *', conSystemControl('rate-prelievo-cron', processHandler, { cron: true }))
