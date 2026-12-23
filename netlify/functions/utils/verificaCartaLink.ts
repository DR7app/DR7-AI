import crypto from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { adminBaseUrl, successUrl, cancelUrl } from './paymentReturnUrls'

const NEXI_BASE_URL = 'https://xpay.nexigroup.com/api/phoenix-0.0/psp/api/v1'

export interface EsitoLinkVerifica {
  ok: boolean
  link?: string
  orderId?: string
  nome?: string
  telefono?: string
  errore?: string
  stato?: number
}

/**
 * Crea un link Nexi VERIFY a 0 euro per il cliente (23/12/2026). Usato dal
 * pulsante "Link verifica carta" (nexi-verifica-carta-link) e, quando la carta
 * viene rifiutata, dal callback per mandare da solo il link nuovo.
 * `extraMeta` finisce in nexi_transactions.metadata (catena dei tentativi).
 */
export async function creaLinkVerificaCarta(
  supabase: SupabaseClient,
  customerId: string,
  ore: number,
  extraMeta: Record<string, unknown> = {},
): Promise<EsitoLinkVerifica> {
  const { data: c } = await supabase.from('customers_extended').select('*').eq('id', customerId).maybeSingle()
  if (!c) return { ok: false, errore: 'Cliente non trovato', stato: 404 }
  const nome = [c.nome, c.cognome].filter(Boolean).join(' ').trim() || c.ragione_sociale || c.denominazione || 'Cliente'
  const email = String(c.email || '').trim()
  const telefono = String(c.telefono || '').trim()

  const apiKey = process.env.NEXI_API_KEY || ''
  if (!apiKey) return { ok: false, errore: 'Configurazione Nexi mancante', stato: 500 }

  // contractId Nexi: max 18 caratteri.
  const orderId = `T${customerId.replace(/-/g, '').slice(0, 8)}${Date.now().toString(36)}`.slice(0, 18)
  const oreOk = Math.max(1, Math.min(8760, Number(ore) || 24))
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
    console.error('[verificaCartaLink] Nexi:', res.status, testo.slice(0, 400), 'correlationId:', correlationId)
    return { ok: false, errore: `Nexi non ha creato il link: ${out.errors?.[0]?.description || `HTTP ${res.status}`}`, stato: 502 }
  }
  const link: string = out.hostedPage
  const { error: insErr } = await supabase.from('nexi_transactions').insert({
    order_id: orderId, booking_id: null, amount_cents: 0, status: 'pending', payment_link: link,
    description: `Verifica carta DR7 - ${nome}`, customer_email: email || null, contract_id: orderId,
    metadata: {
      type: 'verifica_carta', payment_purpose: 'verifica_carta_cliente', customer_id: customerId,
      customer_name: nome, tokenization_requested: true, nexi_security_token: out.securityToken || null,
      expires_at: new Date(Date.now() + oreOk * 3600000).toISOString(),
      ...extraMeta,
    },
  })
  if (insErr) console.error('[verificaCartaLink] insert:', insErr.message)
  return { ok: true, link, orderId, nome, telefono }
}
