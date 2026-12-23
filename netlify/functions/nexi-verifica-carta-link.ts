import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { creaLinkVerificaCarta } from './utils/verificaCartaLink'
import { funzioneFerma } from './utils/systemControl'

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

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

  try {
    const esito = await creaLinkVerificaCarta(supabase, customerId, Number(body.expirationHours) || 24)
    if (!esito.ok) return { statusCode: esito.stato || 500, headers, body: JSON.stringify({ error: esito.errore }) }
    return { statusCode: 200, headers, body: JSON.stringify({ success: true, paymentUrl: esito.link, orderId: esito.orderId }) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[nexi-verifica-carta-link]', msg)
    return { statusCode: 500, headers, body: JSON.stringify({ error: msg }) }
  }
}
