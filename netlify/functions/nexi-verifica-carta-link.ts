import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import crypto from 'crypto'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { adminBaseUrl, successUrl, cancelUrl } from './utils/paymentReturnUrls'
import { funzioneFerma } from './utils/systemControl'

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const NEXI_BASE_URL = 'https://xpay.nexigroup.com/api/phoenix-0.0/psp/api/v1'

/**
 * LINK VERIFICA CARTA A 0 EURO (23/12/2026, direzione: "link a zero, tokenizzare
 * la carta per capire se e' attiva").
 *
 * Clienti > Gestisci > "Link verifica carta". Nexi VERIFY a 0 euro con
 * recurrence CONTRACT_CREATION MIT_UNSCHEDULED (come rate-cambia-carta): il
 * cliente inserisce la carta, niente addebito e niente blocco di fondi. Una
 * carta bloccata, scaduta o finta viene rifiutata da Nexi; una carta buona
 * resta tokenizzata sulla scheda cliente (nexi-payment-callback, payment_purpose
 * 'verifica_carta_cliente') e nel tab Nexi la riga diventa "Carta verificata".
 *
 * Body { customerId, expirationHours? } -> { paymentUrl, orderId }.
 */
export const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin || event.headers.Origin)
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) }

  const { error: authErr } = await requireAuth(event)
  if (authErr) return authErr

  const ferma = await funzioneFerma('pagamenti_online')
  if (ferma) return { statusCode: 503, headers, body: JSON.stringify({ error: ferma }) }

  let body: { customerId?: string; expirationHours?: number } = {}
  try { body = JSON.parse(event.body || '{}') } catch { /* sotto */ }
  const customerId = String(body.customerId || '')
  if (!/^[0-9a-f-]{36}$/i.test(customerId)) return { statusCode: 400, headers, body: JSON.stringify({ error: 'Cliente mancante' }) }

  const { data: c } = await supabase.from('customers_extended').select('*').eq('id', customerId).maybeSingle()
  if (!c) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Cliente non trovato' }) }
  const nome = [c.nome, c.cognome].filter(Boolean).join(' ').trim() || c.ragione_sociale || c.denominazione || 'Cliente'
  const email = String(c.email || '').trim()

  const apiKey = process.env.NEXI_API_KEY || ''
  if (!apiKey) return { statusCode: 500, headers, body: JSON.stringify({ error: 'Configurazione Nexi mancante' }) }

  // contractId Nexi: max 18 caratteri.
  const orderId = `T${customerId.replace(/-/g, '').slice(0, 8)}${Date.now().toString(36)}`.slice(0, 18)
  const ore = Math.max(1, Math.min(8760, Number(body.expirationHours) || 24))
  const payload = {
    order: {
      orderId, amount: '0', currency: 'EUR',
      description: `Verifica carta DR7 - ${nome}`.slice(0, 255),
      customerInfo: { cardHolderEmail: email, cardHolderName: nome },
    },
    paymentSession: {
      actionType: 'VERIFY', amount: '0', language: 'ita',
      resultUrl: successUrl(orderId), cancelUrl: cancelUrl(orderId),
      notificationUrl: `${adminBaseUrl()}/.netlify/functions/nexi-payment-callback`,
      recurrence: { action: 'CONTRACT_CREATION', contractId: orderId, contractType: 'MIT_UNSCHEDULED' },
    },
  }
  const correlationId = crypto.randomUUID()
  try {
    const res = await fetch(`${NEXI_BASE_URL}/orders/hpp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey, 'Correlation-Id': correlationId },
      body: JSON.stringify(payload),
    })
    const testo = await res.text()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let out: any = {}
    try { out = JSON.parse(testo) } catch { /* sotto */ }
    if (!res.ok || !out.hostedPage) {
      console.error('[nexi-verifica-carta-link] Nexi:', res.status, testo.slice(0, 400), 'correlationId:', correlationId)
      return { statusCode: 502, headers, body: JSON.stringify({ error: `Nexi non ha creato il link: ${out.errors?.[0]?.description || `HTTP ${res.status}`}` }) }
    }
    const link: string = out.hostedPage
    const { error: insErr } = await supabase.from('nexi_transactions').insert({
      order_id: orderId, booking_id: null, amount_cents: 0, status: 'pending', payment_link: link,
      description: `Verifica carta DR7 - ${nome}`, customer_email: email || null, contract_id: orderId,
      metadata: {
        type: 'verifica_carta', payment_purpose: 'verifica_carta_cliente', customer_id: customerId,
        customer_name: nome, tokenization_requested: true, nexi_security_token: out.securityToken || null,
        expires_at: new Date(Date.now() + ore * 3600000).toISOString(),
      },
    })
    if (insErr) console.error('[nexi-verifica-carta-link] insert:', insErr.message)
    return { statusCode: 200, headers, body: JSON.stringify({ success: true, paymentUrl: link, orderId }) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[nexi-verifica-carta-link]', msg)
    return { statusCode: 500, headers, body: JSON.stringify({ error: msg }) }
  }
}
