/**
 * 22/12/2026 (direzione, audio 22/12 19:36): ACCONTI RICORRENTI dei dipendenti.
 * Piani creati in Acconti > Acconti ricorrenti (tabella acconti_ricorrenti,
 * migrazione 20261222_acconti_ricorrenti.sql).
 *
 * Ogni ora, per ogni piano attivo con la rata scaduta:
 *  - busta paga: crea l'acconto in acconti_giornalieri (cosi' viene scalato
 *    dalla busta paga come ogni acconto) + WhatsApp pro_acconto_ricorrente;
 *  - carta: addebito MIT sulla carta Nexi salvata, una volta al giorno e solo
 *    dalle 9, finche' passa (+ WhatsApp pro_acconto_ricorrente_carta).
 *    Carta rifiutata: si riprova il giorno dopo, allarme alla direzione al
 *    primo rifiuto. Esito sconosciuto (rete caduta a meta'): piano IN PAUSA e
 *    allarme, mai un secondo addebito alla cieca.
 *
 * Una rata non si crea mai due volte: UNIQUE(piano_id, numero) e il piano si
 * "prende" con un UPDATE condizionato prima di fare qualsiasi cosa.
 */
import { schedule } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import crypto from 'crypto'
import { conSystemControl } from './utils/systemControl'
import { dataRata, testoAccontoRicorrente, type FrequenzaAcconto } from '../../src/utils/accontiRicorrenti'
import { inviaLinkCarta } from './utils/accontoRicorrenteCarta'

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || ''
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const BASE_URL = process.env.URL || 'https://platform.dr7ai.com'
const NEXI_API_KEY = process.env.NEXI_API_KEY || ''
const NEXI_BASE_URL = 'https://xpay.nexigroup.com/api/phoenix-0.0/psp/api/v1'
const LAVORAZIONE_SCADUTA_MS = 15 * 60_000

const oggiRoma = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
const oraRoma = () => Number(new Date().toLocaleString('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hour12: false }))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any

async function addebitaCarta(sb: Sb, p: { contractId: string; amountCents: number; description: string; nome: string; pianoId: string }) {
  const orderId = `AR-${Date.now()}-${Math.floor(Math.random() * 10000)}`.slice(0, 18)
  const payload = {
    order: { orderId, amount: String(p.amountCents), currency: 'EUR', description: p.description.slice(0, 255) },
    contractId: p.contractId,
    captureType: 'IMPLICIT',
  }
  let ok = false
  let errore = ''
  let sconosciuto = false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let risposta: any = {}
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
    if (!ok) {
      errore = risposta.errors?.[0]?.description || esito || `HTTP ${res.status}`
      // 5xx: Nexi potrebbe aver addebitato lo stesso.
      if (res.status >= 500) sconosciuto = true
    }
  } catch (e) {
    errore = e instanceof Error ? e.message : String(e)
    sconosciuto = true
  }
  await sb.from('nexi_transactions').insert({
    order_id: orderId,
    booking_id: null,
    amount_cents: p.amountCents,
    status: ok ? 'completed' : 'failed',
    description: p.description,
    metadata: { type: 'mit_charge', payment_purpose: 'acconto_ricorrente', piano_id: p.pianoId, contract_id: p.contractId, customer_name: p.nome, nexi_response: risposta },
    created_at: new Date().toISOString(),
  }).then(() => undefined, () => undefined)
  return { ok, orderId, errore, sconosciuto }
}

async function allarme(sb: Sb, entita: string, nota: string) {
  try {
    await sb.from('alarm_events').insert({
      alarm_id: 'pag_pagamento_verificare',
      entita,
      priority: 'urgente',
      stato: 'aperto',
      triggered_at: new Date().toISOString(),
      nota,
    })
  } catch (e) {
    console.warn('[acconti-ricorrenti-cron] allarme non creato:', e)
  }
}

async function avvisa(sb: Sb, chiave: string, operatoreId: string, nomeOp: string, v: { importoCents: number; rata: number; totaleRate: number; causale: string }) {
  const { data: t } = await sb.from('system_messages').select('message_body, is_enabled').eq('message_key', chiave).maybeSingle()
  if (!t || t.is_enabled === false || !t.message_body) return 'testo_spento'
  const { data: op } = await sb.from('admins').select('contatto_interno, nome').eq('id', operatoreId).maybeSingle()
  const telefono = String(op?.contatto_interno || '').replace(/\D/g, '')
  if (!telefono) return 'senza_telefono'
  const nome = String(op?.nome || nomeOp || '').trim().split(/\s+/)[0] || ''
  try {
    const res = await fetch(`${BASE_URL}/.netlify/functions/send-whatsapp-notification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customPhone: telefono, customMessage: testoAccontoRicorrente(t.message_body, { nome, ...v }), skipHeader: true, type: 'Acconto Ricorrente' }),
    })
    return res.ok ? 'inviato' : `errore_${res.status}`
  } catch {
    return 'errore_rete'
  }
}

const giro = async () => {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return { statusCode: 500, body: JSON.stringify({ error: 'Supabase non configurato' }) }
  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
  const oggi = oggiRoma()
  const esiti = { trattenute: 0, addebitate: 0, rifiutate: 0, in_pausa: 0 }

  // 22/12/2026 (audio 22:50): piani con la carta in attesa. Autorizzazione
  // firmata -> se la carta c'e' gia' si parte, altrimenti link per registrarla.
  const { data: inAttesa } = await sb.from('acconti_ricorrenti')
    .select('*').eq('stato', 'in_attesa').not('firma_request_id', 'is', null).limit(50)
  for (const p of inAttesa || []) {
    try {
      if (!p.firmato_il) {
        const { data: firma } = await sb.from('signature_requests').select('status, signed_at').eq('id', p.firma_request_id).maybeSingle()
        if (firma?.status !== 'signed') continue
        p.firmato_il = firma.signed_at || new Date().toISOString()
        await sb.from('acconti_ricorrenti').update({ firmato_il: p.firmato_il }).eq('id', p.id)
      }
      if (p.contract_id) {
        await sb.from('acconti_ricorrenti').update({ stato: 'attivo', ultimo_esito: 'Autorizzazione firmata' }).eq('id', p.id)
      } else if (!p.link_carta_inviato_at) {
        // Si segna prima di mandare: due giri insieme non mandano due link.
        const { data: presa } = await sb.from('acconti_ricorrenti').update({ link_carta_inviato_at: new Date().toISOString() })
          .eq('id', p.id).is('link_carta_inviato_at', null).select('id')
        if (presa && presa.length) {
          await inviaLinkCarta(sb, p).catch(async (e: unknown) => {
            await sb.from('acconti_ricorrenti').update({ link_carta_inviato_at: null, errore_avvio: String(e instanceof Error ? e.message : e).slice(0, 300) }).eq('id', p.id)
          })
        }
      }
    } catch (e) {
      console.warn('[acconti-ricorrenti-cron] piano in attesa:', p.id, e)
    }
  }

  const { data: piani, error } = await sb.from('acconti_ricorrenti')
    .select('*').eq('stato', 'attivo').lte('prossima_data', oggi).order('prossima_data').limit(100)
  if (error) return { statusCode: 200, body: JSON.stringify({ motivo: error.message }) }

  for (const p of piani || []) {
    const n = Number(p.rate_fatte) + 1
    if (n > Number(p.numero_rate)) {
      await sb.from('acconti_ricorrenti').update({ stato: 'concluso', prossima_data: null }).eq('id', p.id)
      continue
    }
    const carta = p.metodo === 'carta'
    if (carta && (p.ultimo_tentativo === oggi || oraRoma() < 9)) continue

    // Rimasto "in lavorazione" da un giro caduto a meta': con la carta non si
    // sa se Nexi ha addebitato -> pausa e verifica a mano.
    if (p.in_lavorazione_at) {
      if (Date.now() - new Date(p.in_lavorazione_at).getTime() < LAVORAZIONE_SCADUTA_MS) continue
      if (carta) {
        await sb.from('acconti_ricorrenti').update({ stato: 'in_pausa', in_lavorazione_at: null, ultimo_esito: 'Esito addebito sconosciuto: verificare su Nexi, poi riattivare' }).eq('id', p.id)
        await allarme(sb, `${p.operatore_nome || 'Dipendente'} — acconto ricorrente rata ${n} — €${(p.importo_cents / 100).toFixed(2)}`,
          'Addebito della rata interrotto a meta\': controllare su Nexi se e\' passato. Il piano e\' in pausa (Acconti > Acconti ricorrenti).')
        esiti.in_pausa++
        continue
      }
    }

    // Si prende il piano: chi non vince l'update salta.
    let presa = sb.from('acconti_ricorrenti')
      .update({ in_lavorazione_at: new Date().toISOString(), ...(carta ? { ultimo_tentativo: oggi } : {}) })
      .eq('id', p.id).eq('stato', 'attivo').eq('rate_fatte', p.rate_fatte)
    presa = p.in_lavorazione_at ? presa.eq('in_lavorazione_at', p.in_lavorazione_at) : presa.is('in_lavorazione_at', null)
    const { data: preso } = await presa.select('id')
    if (!preso || !preso.length) continue

    const dataR = String(p.prossima_data).slice(0, 10)
    const causaleRata = `${p.causale} (rata ${n}/${p.numero_rate})`
    let fatta = false

    if (!carta) {
      const { data: riga, error: errRiga } = await sb.from('acconti_ricorrenti_rate')
        .insert({ piano_id: p.id, numero: n, data: dataR, importo_cents: p.importo_cents, esito: 'trattenuta' }).select('id').maybeSingle()
      if (errRiga) {
        // Rata gia' creata (giro doppio): si allinea solo il contatore.
        fatta = /duplicate|unique/i.test(errRiga.message || '')
        if (!fatta) console.error('[acconti-ricorrenti-cron] rata non creata:', errRiga.message)
      } else {
        const { data: acc, error: errAcc } = await sb.from('acconti_giornalieri').insert({
          operatore_id: p.operatore_id,
          operatore_nome: p.operatore_nome,
          data: dataR,
          importo_cents: p.importo_cents,
          causale: causaleRata,
          note: 'Acconto ricorrente: trattenuta in busta paga',
          metodo_pagamento: 'Trattenuta busta paga',
          created_by: p.creato_da,
        }).select('id').maybeSingle()
        if (errAcc) {
          await sb.from('acconti_ricorrenti_rate').delete().eq('id', riga.id)
          console.error('[acconti-ricorrenti-cron] acconto non creato:', errAcc.message)
        } else {
          await sb.from('acconti_ricorrenti_rate').update({ acconto_id: acc?.id || null }).eq('id', riga.id)
          fatta = true
          esiti.trattenute++
          await avvisa(sb, 'pro_acconto_ricorrente', p.operatore_id, p.operatore_nome || '', { importoCents: p.importo_cents, rata: n, totaleRate: p.numero_rate, causale: p.causale })
        }
      }
    } else {
      const esito = await addebitaCarta(sb, {
        contractId: p.contract_id, amountCents: p.importo_cents, description: `DR7 ${causaleRata}`, nome: p.operatore_nome || '', pianoId: p.id,
      })
      if (esito.ok) {
        await sb.from('acconti_ricorrenti_rate').insert({ piano_id: p.id, numero: n, data: dataR, importo_cents: p.importo_cents, esito: 'addebitata', order_id: esito.orderId })
        fatta = true
        esiti.addebitate++
        await avvisa(sb, 'pro_acconto_ricorrente_carta', p.operatore_id, p.operatore_nome || '', { importoCents: p.importo_cents, rata: n, totaleRate: p.numero_rate, causale: p.causale })
      } else if (esito.sconosciuto) {
        await sb.from('acconti_ricorrenti').update({ stato: 'in_pausa', in_lavorazione_at: null, ultimo_esito: `Esito sconosciuto (${esito.errore.slice(0, 150)}): verificare su Nexi, poi riattivare` }).eq('id', p.id)
        await allarme(sb, `${p.operatore_nome || 'Dipendente'} — acconto ricorrente rata ${n} — €${(p.importo_cents / 100).toFixed(2)} — ordine ${esito.orderId}`,
          'Risposta di Nexi non chiara: controllare se l\'addebito e\' passato. Il piano e\' in pausa (Acconti > Acconti ricorrenti).')
        esiti.in_pausa++
        continue
      } else {
        const primoRifiuto = !String(p.ultimo_esito || '').startsWith('Carta rifiutata')
        await sb.from('acconti_ricorrenti').update({ in_lavorazione_at: null, ultimo_esito: `Carta rifiutata: ${esito.errore.slice(0, 200)}` }).eq('id', p.id)
        if (primoRifiuto) {
          await allarme(sb, `${p.operatore_nome || 'Dipendente'} — acconto ricorrente rata ${n} — €${(p.importo_cents / 100).toFixed(2)}`,
            `Carta rifiutata (${esito.errore.slice(0, 120)}). Si riprova ogni giorno; si puo' passare il piano a trattenuta in busta paga.`)
        }
        esiti.rifiutate++
        continue
      }
    }

    if (fatta) {
      const finito = n >= Number(p.numero_rate)
      await sb.from('acconti_ricorrenti').update({
        rate_fatte: n,
        prossima_data: finito ? null : dataRata(String(p.data_inizio), p.frequenza as FrequenzaAcconto, n + 1),
        stato: finito ? 'concluso' : 'attivo',
        in_lavorazione_at: null,
        ultimo_esito: carta ? 'Addebitata' : 'Trattenuta',
      }).eq('id', p.id)
    } else {
      await sb.from('acconti_ricorrenti').update({ in_lavorazione_at: null }).eq('id', p.id)
    }
  }
  return { statusCode: 200, body: JSON.stringify(esiti) }
}

export const handler = schedule('23 * * * *', conSystemControl('acconti-ricorrenti-cron', giro, { cron: true }))
