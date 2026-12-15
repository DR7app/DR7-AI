import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import crypto from 'crypto'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { adminBaseUrl, successUrl, cancelUrl } from './utils/paymentReturnUrls'
import { funzioneFerma } from './utils/systemControl'
import { pianiSuConto } from '../../src/utils/ibanRate'
import { applicaCartaAlPiano, avvisaCartaAggiornata } from './utils/rate'

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const NEXI_API_KEY = process.env.NEXI_API_KEY!
const NEXI_BASE_URL = 'https://xpay.nexigroup.com/api/phoenix-0.0/psp/api/v1'

/**
 * PAGAMENTO A RATE — cambio della carta di un piano (11/12/2026, direzione).
 *
 * Body { pianoId, contractId }  -> carta gia' salvata del cliente: diventa
 *   subito la carta del piano e di tutte le rate NON ancora pagate. Le rate
 *   pagate non si toccano.
 * Body { pianoId, nuovaCarta: true } -> al cliente parte un link Nexi di
 *   VERIFICA A 0 EURO (actionType VERIFY, amount 0, recurrence
 *   CONTRACT_CREATION MIT_UNSCHEDULED, come i link di pagamento): inserisce la
 *   carta, niente addebito, la carta resta tokenizzata. Quando Nexi conferma
 *   (nexi-payment-callback, payment_purpose 'cambio_carta_rate') la carta va
 *   sulla scheda del cliente e sulle rate non pagate. Fino ad allora resta la
 *   carta di prima: nessuna scadenza saltata. Il link in attesa si ritrova in
 *   nexi_transactions (metadata.piano_id, status 'pending'): nessuna colonna nuova.
 *
 * Il WhatsApp al cliente e' il messaggio Pro "Cambio carta rate"
 * (rata_cambio_carta), modificabile in Messaggi di Sistema Pro.
 */

export const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin || event.headers.Origin)
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) }

  const { error: authErr } = await requireAuth(event)
  if (authErr) return authErr

  let body: { pianoId?: string; contractId?: string; etichetta?: string; nuovaCarta?: boolean } = {}
  try { body = JSON.parse(event.body || '{}') } catch { /* sotto */ }
  const pianoId = String(body.pianoId || '')
  if (!/^[0-9a-f-]{36}$/i.test(pianoId)) return { statusCode: 400, headers, body: JSON.stringify({ error: 'pianoId mancante' }) }

  const { data: piano } = await supabase.from('booking_rate_piani').select('id, booking_id, riferimento_mandato, stato').eq('id', pianoId).maybeSingle()
  if (!piano) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Piano non trovato' }) }
  if (piano.stato !== 'attivo') return { statusCode: 400, headers, body: JSON.stringify({ error: 'Il piano e\' annullato' }) }

  try {
    if ((await pianiSuConto(supabase, [pianoId])).size) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'Il piano si addebita su IBAN: non ha una carta. Per passare alla carta, annulla le rate non pagate e crea un piano nuovo.' }) }
    }
    // ── 1) Carta gia' salvata ──────────────────────────────────────────
    if (!body.nuovaCarta) {
      const contractId = String(body.contractId || '').trim()
      if (!contractId) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Carta mancante' }) }
      await applicaCartaAlPiano(supabase, pianoId, contractId, body.etichetta || null)
      await avvisaCartaAggiornata(supabase, pianoId, body.etichetta || null)
      return { statusCode: 200, headers, body: JSON.stringify({ success: true }) }
    }

    // ── 2) Nuova carta: link di verifica a 0 euro ──────────────────────
    const fermaPagamenti = await funzioneFerma('pagamenti_online')
    if (fermaPagamenti) return { statusCode: 503, headers, body: JSON.stringify({ error: fermaPagamenti }) }

    const { data: b } = await supabase.from('bookings')
      .select('id, customer_name, customer_email, customer_phone, service_type, booking_details')
      .eq('id', piano.booking_id).maybeSingle()
    if (!b) throw new Error('Prenotazione non trovata')
    const bd = (b.booking_details || {}) as Record<string, any>
    const customerId = bd.customer?.customerId || bd.customer?.id || bd.customer_id || null
    const nome = b.customer_name || bd.customer?.fullName || 'Cliente'
    const email = b.customer_email || bd.customer?.email || ''
    const telefono = b.customer_phone || bd.customer?.phone || ''

    // contractId Nexi: max 18 caratteri (vedi nexi_hpp_sito_tokenizzazione).
    const orderId = `V${pianoId.replace(/-/g, '').slice(0, 8)}${Date.now().toString(36)}`.slice(0, 18)
    const payload = {
      order: {
        orderId,
        amount: '0',
        currency: 'EUR',
        description: `Verifica carta rate ${piano.riferimento_mandato}`,
        customerInfo: { cardHolderEmail: email, cardHolderName: nome },
      },
      paymentSession: {
        actionType: 'VERIFY',
        amount: '0',
        language: 'ita',
        resultUrl: successUrl(orderId),
        cancelUrl: cancelUrl(orderId),
        notificationUrl: `${adminBaseUrl()}/.netlify/functions/nexi-payment-callback`,
        recurrence: { action: 'CONTRACT_CREATION', contractId: orderId, contractType: 'MIT_UNSCHEDULED' },
      },
    }
    const correlationId = crypto.randomUUID()
    const res = await fetch(`${NEXI_BASE_URL}/orders/hpp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': NEXI_API_KEY, 'Correlation-Id': correlationId },
      body: JSON.stringify(payload),
    })
    const testo = await res.text()
    let out: any = {}
    try { out = JSON.parse(testo) } catch { /* sotto */ }
    if (!res.ok || !out.hostedPage) {
      console.error('[rate-cambia-carta] Nexi:', res.status, testo.slice(0, 500), 'correlationId:', correlationId)
      throw new Error(`Nexi non ha creato il link di verifica: ${out.errors?.[0]?.description || `HTTP ${res.status}`}`)
    }
    const link: string = out.hostedPage

    await supabase.from('nexi_transactions').insert({
      order_id: orderId,
      booking_id: b.id,
      amount_cents: 0,
      status: 'pending',
      payment_link: link,
      description: `Verifica carta rate ${piano.riferimento_mandato}`,
      customer_email: email || null,
      contract_id: orderId,
      metadata: {
        type: 'verifica_carta',
        payment_purpose: 'cambio_carta_rate',
        piano_id: pianoId,
        customer_id: customerId,
        customer_name: nome,
        tokenization_requested: true,
        nexi_security_token: out.securityToken || null,
      },
    })

    let inviato = false
    if (telefono) {
      const r = await fetch(`${adminBaseUrl()}/.netlify/functions/send-whatsapp-notification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customPhone: telefono,
          booking: { id: b.id, service_type: b.service_type || 'car_rental' },
          templateKey: 'rata_cambio_carta',
          templateVars: {
            '{customer_name}': nome,
            '{nome}': String(nome).split(' ')[0] || 'Cliente',
            '{link}': link,
            '{payment_link}': link,
            '{riferimento}': piano.riferimento_mandato,
          },
        }),
      }).catch(() => null)
      // 200 con skipped = messaggio Pro non ancora creato: per il gestionale non e' partito.
      const esito = r && r.ok ? await r.json().catch(() => ({})) : null
      inviato = !!esito && !esito.skipped && esito.success !== false
    }
    return { statusCode: 200, headers, body: JSON.stringify({ success: true, link, inviato }) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[rate-cambia-carta]', pianoId, msg)
    return { statusCode: 500, headers, body: JSON.stringify({ error: msg }) }
  }
}
