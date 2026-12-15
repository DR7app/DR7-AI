import { Handler, schedule } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import crypto from 'crypto'
import { conSystemControl } from './utils/systemControl'
import { registraRataPagata } from './utils/rate'
import { pianiSuConto } from '../../src/utils/ibanRate'
import { RATE_CONFIG_KEY, normalizzaConfigRate, oggiRoma, oraRoma, giorniTra, giornoDopo } from '../../src/utils/pianoRate'

/**
 * PAGAMENTO A RATE — addebito delle rate (11/12/2026, direzione).
 *
 * Ogni ora, dall'ora impostata in Centralina Pro > Pagamento a rate:
 *  1. rata scaduta con carta Nexi salvata: addebito MIT, UN tentativo al
 *     giorno finche' non e' pagata (direzione 11/12). Passa = rata pagata +
 *     fattura (utils/rate.ts).
 *  2. carta rifiutata: lo stesso giorno il link ("Richiesta pagamento") e
 *     subito dopo "Rata non addebitata" (Messaggi di Sistema Pro).
 *     Senza carta: link con "Richiesta pagamento", rinnovato a scadenza.
 *     Una rata alla volta per prenotazione: la piu' vecchia (un link nuovo
 *     sostituisce quelli in attesa).
 *  3. oltre i giorni di ritardo impostati: allarme staff (una volta).
 *  4. il giorno prima della rata: promemoria "tra 24 ore" (pro_rata_promemoria), una volta.
 *
 * Piano su IBAN (15/12/2026): niente carta e niente link, l'addebito lo fa la
 * banca e la rata la segna lo staff (rata-incassata). Restano promemoria e allarme.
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
const ESITO_SCONOSCIUTO = 'esito sconosciuto'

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

/**
 * Link di pagamento della rata + WhatsApp.
 *  - sempre: il link con il messaggio "Richiesta pagamento" (payment_link_customer);
 *  - carta rifiutata: subito dopo, il messaggio Pro "Rata non addebitata"
 *    (rata_non_addebitata -> pro_rata_non_addebitata).
 */
async function mandaLink(rata: any, b: any, validitaGiorni: number, cartaRifiutata: boolean): Promise<string | null> {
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
          '{numero_rata}': String(rata.numero),
          '{scadenza}': new Date(`${String(rata.scadenza).slice(0, 10)}T12:00:00Z`).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }),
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
    // Carta rifiutata: dopo il link, il messaggio Pro "Rata non addebitata"
    // ("...tramite il link che le abbiamo appena inviato").
    if (cartaRifiutata) {
      await fetch(`${BASE_URL()}/.netlify/functions/send-whatsapp-notification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customPhone: telefono,
          booking: { id: b.id, service_type: b.service_type || 'car_rental' },
          templateKey: 'rata_non_addebitata',
          templateVars: {
            '{customer_name}': nome,
            '{nome}': String(nome).split(' ')[0] || 'Cliente',
            '{booking_id}': ref,
            '{booking_ref}': ref,
            '{numero_rata}': String(rata.numero),
            '{importo}': importo.toFixed(2),
            '{amount}': importo.toFixed(2),
            '{scadenza}': new Date(`${String(rata.scadenza).slice(0, 10)}T12:00:00Z`).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }),
            '{link}': link.paymentUrl,
            '{payment_link}': link.paymentUrl,
          },
        }),
      }).catch(e => console.error(`[rate-prelievo] WhatsApp rata non addebitata ${rata.id}:`, e))
    }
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
    .update({ stato: 'da_pagare', in_lavorazione_at: null, carta_esito: `${ESITO_SCONOSCIUTO} (giro interrotto): verificare su Nexi, la carta non si riprova da sola` })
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

  // Se non si sa quali piani sono su IBAN non si addebita nulla: si riprova fra un'ora.
  let suConto: Map<string, string>
  try {
    suConto = await pianiSuConto(supabase, (rate || []).map(r => r.piano_id))
  } catch (e) {
    console.error('[rate-prelievo] piani su IBAN non letti, giro saltato:', (e as { message?: string })?.message || e)
    return { statusCode: 200, body: JSON.stringify({ skipped: 'piani_iban_non_letti' }) }
  }

  const esiti = { pagate: 0, carte_rifiutate: 0, link: 0, allarmi: 0, promemoria: 0 }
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

    // 1) Carta: un tentativo al giorno finche' la rata non e' pagata.
    //    Esito sconosciuto (giro interrotto a meta') = niente piu' carta in
    //    automatico: non si sa se Nexi ha addebitato. Si va avanti col link.
    const conIban = suConto.has(rata.piano_id)
    const giornoTentativo = rata.carta_tentata_at ? oggiRoma(new Date(rata.carta_tentata_at)) : null
    const cartaBloccata = String(rata.carta_esito || '').startsWith(ESITO_SCONOSCIUTO)
    let cartaRifiutataOggi = false
    if (!conIban && rata.contract_id && !cartaBloccata && giornoTentativo !== oggi) {
      let presaQ = supabase.from('booking_rate')
        .update({ stato: 'in_lavorazione', in_lavorazione_at: adesso.toISOString(), carta_tentata_at: adesso.toISOString() })
        .eq('id', rata.id).eq('stato', 'da_pagare')
      presaQ = rata.carta_tentata_at ? presaQ.eq('carta_tentata_at', rata.carta_tentata_at) : presaQ.is('carta_tentata_at', null)
      const { data: presa } = await presaQ.select('id')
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
        const segnata = await registraRataPagata(supabase, rata.id, { orderId: esito.orderId, con: 'carta' })
        if (!segnata) {
          // Pagata col link proprio mentre si addebitava la carta: due incassi.
          await supabase.from('alarm_events').insert({
            alarm_id: 'pag_pagamento_verificare',
            booking_id: b.id,
            entita: `${b.customer_name || 'Cliente'} — rata ${rata.numero} — €${(rata.importo_cents / 100).toFixed(2)} — ordine Nexi ${esito.orderId}`,
            priority: 'urgente',
            stato: 'aperto',
            triggered_at: adesso.toISOString(),
            nota: `Rata ${rata.numero} addebitata sulla carta ma risultava gia' pagata (link). Possibile doppio incasso: verificare e rimborsare a mano.`,
          })
        } else {
          esiti.pagate++
        }
        continue
      }
      esiti.carte_rifiutate++
      cartaRifiutataOggi = true
      await supabase.from('booking_rate')
        .update({ stato: 'da_pagare', in_lavorazione_at: null, carta_esito: esito.errore.slice(0, 300) })
        .eq('id', rata.id).eq('stato', 'in_lavorazione')
    }

    // 2) Link + WhatsApp.
    //    Carta rifiutata oggi: messaggio "Rata non addebitata" col link, ogni giorno.
    //    Senza carta (o carta ferma per esito sconosciuto): "Richiesta pagamento",
    //    rinnovato quando il link precedente e' scaduto.
    const ultimo = rata.link_inviato_at ? new Date(rata.link_inviato_at).getTime() : 0
    const daMandare = cartaRifiutataOggi
      || !conIban && (!rata.contract_id || cartaBloccata) && (!ultimo || adesso.getTime() - ultimo >= cfg.giorni_validita_link * 86_400_000 - 30 * 60_000)
    if (daMandare) {
      let blocco = supabase.from('booking_rate').update({ link_inviato_at: adesso.toISOString() }).eq('id', rata.id).eq('stato', 'da_pagare')
      blocco = rata.link_inviato_at ? blocco.eq('link_inviato_at', rata.link_inviato_at) : blocco.is('link_inviato_at', null)
      const { data: presa } = await blocco.select('id')
      if (presa && presa.length) {
        const url = await mandaLink(rata, b, cfg.giorni_validita_link, cartaRifiutataOggi)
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
          nota: `Rata ${rata.numero} del ${String(rata.scadenza).slice(0, 10)} non pagata (DR7-${ref}).${rata.carta_esito ? ` Carta: ${rata.carta_esito}.` : ''} ${conIban ? 'Addebito su IBAN: verificare l\'incasso in banca e segnarla in Pagamenti a rate.' : 'Il link viene rimandato ogni giorno.'}`,
        })
        if (errAllarme && errAllarme.code !== '23505') console.error('[rate-prelievo] allarme non creato:', errAllarme.message)
        esiti.allarmi++
      }
    }
  }

  // 4) Promemoria del giorno prima, una volta per rata.
  const domani = giornoDopo(oggi)
  const { data: perDomani, error: errDomani } = await supabase
    .from('booking_rate')
    .select('*')
    .eq('stato', 'da_pagare')
    .eq('scadenza', domani)
    .is('promemoria_inviato_at', null)
    .limit(200)
  if (errDomani) console.warn('[rate-prelievo] promemoria: lettura non riuscita (colonna promemoria_inviato_at?):', errDomani.message)
  for (const rata of perDomani || []) {
    if (Date.now() - inizio > BUDGET_MS) break
    const { data: presa } = await supabase.from('booking_rate')
      .update({ promemoria_inviato_at: adesso.toISOString() }).eq('id', rata.id).is('promemoria_inviato_at', null).select('id')
    if (!presa || !presa.length) continue
    const { data: b } = await supabase
      .from('bookings')
      .select('id, status, customer_name, customer_phone, service_type, booking_details')
      .eq('id', rata.booking_id)
      .maybeSingle()
    if (!b || ANNULLATA.has(String(b.status || '').toLowerCase())) continue
    const telefono = b.customer_phone || b.booking_details?.customer?.phone
    if (!telefono) continue
    const nome = b.customer_name || b.booking_details?.customer?.fullName || 'Cliente'
    const ref = String(b.id).substring(0, 8).toUpperCase()
    await fetch(`${BASE_URL()}/.netlify/functions/send-whatsapp-notification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customPhone: telefono,
        booking: { id: b.id, service_type: b.service_type || 'car_rental' },
        templateKey: 'rata_promemoria',
        templateVars: {
          '{customer_name}': nome,
          '{nome}': String(nome).split(' ')[0] || 'Cliente',
          '{booking_id}': ref,
          '{booking_ref}': ref,
          '{numero_rata}': String(rata.numero),
          '{importo}': (rata.importo_cents / 100).toFixed(2),
          '{amount}': (rata.importo_cents / 100).toFixed(2),
          '{scadenza}': new Date(`${domani}T12:00:00Z`).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }),
        },
      }),
    }).catch(e => console.error(`[rate-prelievo] promemoria rata ${rata.id}:`, e))
    esiti.promemoria++
  }

  console.log('[rate-prelievo]', JSON.stringify(esiti))
  return { statusCode: 200, body: JSON.stringify(esiti) }
}

export const handler = schedule('7 * * * *', conSystemControl('rate-prelievo-cron', processHandler, { cron: true }))
