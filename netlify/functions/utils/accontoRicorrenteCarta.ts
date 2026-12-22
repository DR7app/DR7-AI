/**
 * 22/12/2026 (direzione, audio 22/12 22:50): acconto ricorrente con ADDEBITO
 * SULLA CARTA, "identico all'acquisto della macchina a rate":
 *  1. autorizzazione all'addebito (Mod. SDD-01, parte B carta) in firma con
 *     DR7 Trust al dipendente;
 *  2. firmata, se non c'e' una carta: link Nexi di verifica (0 euro) che la
 *     registra (nexi-payment-callback, payment_purpose 'carta_acconto_ricorrente');
 *  3. carta registrata: il piano passa ad attivo e acconti-ricorrenti-cron addebita.
 * Usato da acconto-ricorrente-avvia (pulsanti) e dal cron (dopo la firma).
 */
import crypto from 'crypto'
import { creaMandatoRatePdf, type DatiMandatoPdf } from './mandatoRatePdf'
import { leggiModelloRate } from './modelloRate'
import { adminBaseUrl, successUrl, cancelUrl } from './paymentReturnUrls'
import { percorsoStorage } from '../../../src/utils/percorsoStorage'
import { dataRata, testoAccontoRicorrente, ETICHETTA_FREQUENZA, type FrequenzaAcconto } from '../../../src/utils/accontiRicorrenti'

const NEXI_BASE_URL = 'https://xpay.nexigroup.com/api/phoenix-0.0/psp/api/v1'
const euro = (cents: number) => `€ ${(cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const importo = (cents: number) => (cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dataIt = (iso: string) => {
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00Z`) : new Date(iso)
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Piano = Record<string, any>

export const riferimentoAcconto = (p: Piano) => p.riferimento || `DR7-ACC-${String(p.id).replace(/-/g, '').slice(0, 6).toUpperCase()}`

/** Dati del dipendente: dalla scheda cliente scelta nel piano (mai per nome o email). */
async function datiDipendente(sb: Sb, p: Piano) {
  const { data: c } = p.cliente_id
    ? await sb.from('customers_extended').select('*').eq('id', p.cliente_id).maybeSingle()
    : { data: null }
  const { data: op } = await sb.from('admins').select('nome, email, contatto_interno').eq('id', p.operatore_id).maybeSingle()
  const nome = [c?.nome, c?.cognome].filter(Boolean).join(' ') || op?.nome || p.operatore_nome || ''
  const indirizzo = [
    c?.indirizzo,
    [c?.cap || c?.codice_postale, c?.citta_residenza].filter(Boolean).join(' '),
    c?.provincia_residenza ? `(${c.provincia_residenza})` : '',
  ].filter(Boolean).join(', ').replace(/, \(/, ' (')
  return {
    nome,
    indirizzo,
    cf: c?.codice_fiscale || '',
    email: c?.email || op?.email || '',
    // Il messaggio va al numero del dipendente (Contatto interno); se manca, quello della scheda.
    telefono: String(op?.contatto_interno || c?.telefono || ''),
  }
}

/** 1) Autorizzazione all'addebito in firma. Ritorna l'id della richiesta di firma. */
export async function inviaAutorizzazione(sb: Sb, p: Piano): Promise<string> {
  const rif = riferimentoAcconto(p)
  const dip = await datiDipendente(sb, p)
  if (!dip.telefono && !dip.email) throw new Error('Il dipendente non ha ne\' telefono ne\' email: compila il Contatto interno o la scheda cliente')
  const freq = p.frequenza as FrequenzaAcconto
  const n = Number(p.numero_rate)
  const rate = Array.from({ length: n }, (_, i) => ({
    numero: i + 1,
    data: dataIt(dataRata(String(p.data_inizio), freq, i + 1)),
    importo: importo(p.importo_cents),
  }))
  const oggi = dataIt(new Date().toISOString())
  const giorno = Number(String(p.data_inizio).slice(8, 10))
  const dati: DatiMandatoPdf = {
    riferimento: rif,
    contrattoN: rif,
    praticaN: rif.replace('DR7-ACC-', ''),
    dataContratto: dataIt(p.creato_il || new Date().toISOString()),
    tipoContratto: 'Acconto dipendente',
    debitore: { nome: dip.nome, indirizzo: dip.indirizzo, cfPiva: dip.cf, email: dip.email, telefono: dip.telefono },
    veicolo: { marcaModello: String(p.causale || ''), targa: '', telaio: '' },
    conto: null,
    cadenza: ETICHETTA_FREQUENZA[freq] || freq,
    giorni: freq === 'mensile' ? `il ${giorno} di ogni mese` : freq === 'annuale' ? `ogni anno dal ${dataIt(String(p.data_inizio))}` : `dal ${dataIt(String(p.data_inizio))}`,
    nRate: String(n),
    importoRata: euro(p.importo_cents),
    primaRata: rate[0].data,
    ultimaRata: rate[rate.length - 1].data,
    totale: euro(p.importo_cents * n),
    luogoData: `Cagliari, ${oggi}`,
    rate,
    firmaCreditore: { nome: 'Ilenia Campagnola', data: oggi },
  }
  const { bytes, posizioniFirma } = await creaMandatoRatePdf(dati, (await leggiModelloRate(sb, 'autorizzazione')).bytes)
  const percorso = percorsoStorage(`mandati-rate/${rif}_${Date.now()}.pdf`)
  const { error: eUp } = await sb.storage.from('contracts').upload(percorso, bytes, { contentType: 'application/pdf', upsert: false })
  if (eUp) throw new Error('Upload del PDF non riuscito: ' + eUp.message)
  const documentoUrl = sb.storage.from('contracts').getPublicUrl(percorso).data.publicUrl

  // La firma precedente ancora in attesa (rinvio) non deve restare aperta.
  if (p.firma_request_id && !p.firmato_il) {
    await sb.from('signature_requests').update({ status: 'superseded', updated_at: new Date().toISOString() })
      .eq('id', p.firma_request_id).in('status', ['pending', 'otp_sent', 'otp_verified'])
  }
  const res = await fetch(`${adminBaseUrl()}/.netlify/functions/document-sign-init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      documentUrl: documentoUrl,
      documentName: `Autorizzazione addebito ${rif} — ${p.causale}`,
      signerName: dip.nome || 'Dipendente',
      signerEmail: dip.email,
      signerPhone: dip.telefono,
      posizioniFirma,
    }),
  })
  const out = await res.json().catch(() => ({}))
  if (!res.ok || !out.requestId) throw new Error(out.error || out.details || `Invio in firma non riuscito (HTTP ${res.status})`)
  await sb.from('acconti_ricorrenti').update({
    riferimento: rif, documento_url: documentoUrl, firma_request_id: out.requestId,
    firma_inviata_at: new Date().toISOString(), firmato_il: null, errore_avvio: null,
  }).eq('id', p.id)
  return out.requestId
}

/** 2) Link di verifica carta (0 euro) + WhatsApp al dipendente. Ritorna il link. */
export async function inviaLinkCarta(sb: Sb, p: Piano): Promise<{ link: string; inviato: boolean }> {
  const apiKey = process.env.NEXI_API_KEY || ''
  if (!apiKey) throw new Error('Configurazione Nexi mancante')
  const rif = riferimentoAcconto(p)
  const dip = await datiDipendente(sb, p)
  const orderId = `Q${String(p.id).replace(/-/g, '').slice(0, 8)}${Date.now().toString(36)}`.slice(0, 18)
  const payload = {
    order: {
      orderId, amount: '0', currency: 'EUR',
      description: `Verifica carta ${rif}`,
      customerInfo: { cardHolderEmail: dip.email, cardHolderName: dip.nome },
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
    console.error('[accontoRicorrenteCarta] Nexi:', res.status, testo.slice(0, 300), 'correlationId:', correlationId)
    throw new Error(`Nexi non ha creato il link della carta: ${out.errors?.[0]?.description || `HTTP ${res.status}`}`)
  }
  const link: string = out.hostedPage
  await sb.from('nexi_transactions').insert({
    order_id: orderId, booking_id: null, amount_cents: 0, status: 'pending', payment_link: link,
    description: `Verifica carta ${rif}`, customer_email: dip.email || null, contract_id: orderId,
    metadata: {
      type: 'verifica_carta', payment_purpose: 'carta_acconto_ricorrente', acconto_piano_id: p.id,
      customer_id: p.cliente_id || null, customer_name: dip.nome, tokenization_requested: true,
      nexi_security_token: out.securityToken || null,
    },
  })
  await sb.from('acconti_ricorrenti').update({ link_carta: link, link_carta_inviato_at: new Date().toISOString(), errore_avvio: null }).eq('id', p.id)

  let inviato = false
  const telefono = dip.telefono.replace(/\D/g, '')
  const { data: t } = await sb.from('system_messages').select('message_body, is_enabled').eq('message_key', 'pro_acconto_ricorrente_link_carta').maybeSingle()
  if (telefono && t?.message_body && t.is_enabled !== false) {
    const testoMsg = testoAccontoRicorrente(t.message_body, {
      nome: dip.nome.split(/\s+/)[0] || '', importoCents: p.importo_cents, rata: 0, totaleRate: Number(p.numero_rate), causale: String(p.causale || ''),
    }).split('{link}').join(link)
    const r = await fetch(`${adminBaseUrl()}/.netlify/functions/send-whatsapp-notification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customPhone: telefono, customMessage: testoMsg, skipHeader: true, type: 'Acconto Ricorrente' }),
    }).catch(() => null)
    inviato = !!r && r.ok
  }
  return { link, inviato }
}
