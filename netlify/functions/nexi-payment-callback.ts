import { getCorsOrigin } from './cors-headers'
import { Handler } from '@netlify/functions';
import { scopoPagamento } from './utils/scopoPagamento';
import { registraRataPagata, collegaCartaAlleRate, applicaCartaAlPiano, avvisaCartaAggiornata } from './utils/rate';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { detectCardType, logCardAttempt, voidNexiTransaction, cancelBooking, notifyPrepaidBlocked } from './prepaid-card-guard';
import { renderTemplate } from './utils/messageTemplates';
import { getClubCashbackPct } from './utils/dr7ClubCashback';
import { fetchNexiCardInfo } from './utils/nexiCardInfo';
import { lookupBin as lookupBinShared } from './utils/binLookup';
import { applyTokenizedCardUpdate } from './utils/nexiCards';
import { getAdminNotificationPhone } from './utils/notificationPhone';
import { inviaRichiestaIbanCauzione } from './utils/richiestaIbanCauzione';
import { funzioneFerma } from './utils/systemControl';
import { decidiPagamentoTardivo, TOLLERANZA_SCADENZA_MS, type EsitoPagamentoTardivo } from './utils/pagamentoTardivo';
import { sostituisciLinkInAttesa } from './utils/linkInAttesa';
import { nettoVoce, giaFatturato, daFatturare } from '../../src/utils/fatturazioneVoci';
import { isPrenotazioneTour } from '../../src/utils/prenotazioneTour';

// Interruttore System Control: WhatsApp spento = avviso admin saltato, il
// pagamento resta registrato e tutto il resto prosegue.
async function whatsappFermo(): Promise<boolean> {
    const ferma = await funzioneFerma('invio_whatsapp');
    if (ferma) console.warn('[nexi-payment-callback] invio saltato: ' + ferma);
    return !!ferma;
}

const supabaseUrl = process.env.VITE_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabase = createClient(supabaseUrl, supabaseServiceKey);

const GREEN_API_INSTANCE_ID = process.env.GREEN_API_INSTANCE_ID;
const GREEN_API_TOKEN = process.env.GREEN_API_TOKEN;
const NEXI_API_KEY = process.env.NEXI_API_KEY!;
const NEXI_BASE_URL = 'https://xpay.nexigroup.com/api/phoenix-0.0/psp/api/v1';

// Fetch operation details from Nexi to get card info (maskedPan, card type)
/**
 * Cauzione pagata dal cliente col link INCASSO: stessi messaggi del tasto
 * "Segna incassata" in CauzioniTab.
 *   1. evento `on_cauzione_collected` (i template con trigger "Cauzione incassata");
 *   2. se nessun template e' partito per evento, il messaggio `cauzione_incassata`;
 *   3. la Richiesta IBAN (utils/richiestaIbanCauzione.ts, una volta sola).
 */
async function notificaCauzioneIncassataViaLink(cauzione: {
    id: string; cliente_id: string | null; importo: number | null;
    riferimento_contratto_id: string | null; veicolo_id: string | null;
}): Promise<void> {
    const baseUrl = process.env.URL || 'https://platform.dr7ai.com';

    let inviatiPerEvento = 0;
    try {
        const res = await fetch(`${baseUrl}/.netlify/functions/trigger-system-event`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event: 'on_cauzione_collected', entityType: 'cauzione', entityId: cauzione.id }),
        });
        const j = await res.json().catch(() => ({}));
        inviatiPerEvento = Number(j?.sent || 0);
    } catch (e) {
        console.warn('[nexi-payment-callback] on_cauzione_collected fallito (non bloccante):', e);
    }

    const { data: cust } = cauzione.cliente_id
        ? await supabase.from('customers_extended')
            .select('nome, cognome, email, telefono, ragione_sociale')
            .eq('id', cauzione.cliente_id).maybeSingle()
        : { data: null };
    const phone = (cust?.telefono || '').trim();
    if (!phone) {
        console.warn(`[nexi-payment-callback] Cauzione ${cauzione.id}: nessun telefono cliente`);
        return;
    }
    const customerName = cust?.ragione_sociale || `${cust?.nome || ''} ${cust?.cognome || ''}`.trim() || 'Cliente';
    const firstName = customerName.split(' ')[0] || 'Cliente';
    const amountStr = Number(cauzione.importo || 0).toFixed(2);

    if (inviatiPerEvento === 0) {
        let vehicleName = '';
        let targa = '';
        if (cauzione.veicolo_id) {
            const { data: v } = await supabase.from('vehicles').select('display_name, plate').eq('id', cauzione.veicolo_id).maybeSingle();
            vehicleName = v?.display_name || '';
            targa = v?.plate || '';
        }
        await fetch(`${baseUrl}/.netlify/functions/send-whatsapp-notification`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                customPhone: phone,
                templateKey: 'cauzione_incassata',
                booking: { service_type: 'rental' },
                templateVars: {
                    '{nome}': firstName,
                    '{nome cliente}': customerName,
                    '{nome_cliente}': customerName,
                    '{cliente}': customerName,
                    '{customer_name}': customerName,
                    '{amount}': amountStr,
                    '{importo}': amountStr,
                    '{total}': amountStr,
                    '{vehicle_name}': vehicleName,
                    '{targa}': targa,
                    '{data}': new Date().toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' }),
                },
            }),
        }).catch(e => console.warn('[nexi-payment-callback] cauzione_incassata fallito (non bloccante):', e));
    }

    const esito = await inviaRichiestaIbanCauzione(supabase, cauzione.id);
    console.log(`[nexi-payment-callback] Cauzione ${cauzione.id}: Richiesta IBAN -> ${esito}`);
}

/**
 * 01/10/2026: allarme staff per un pagamento Nexi incassato ma NON applicato
 * (link scaduto o sostituito su prenotazione annullata / gia' saldata).
 *
 * Riusa i canali che esistono gia', nessun template nuovo:
 *   1. `alarm_events` con la voce di catalogo `pag_pagamento_verificare`
 *      ("Pagamento da verificare"): compare nel pannello Allarmi aperti di
 *      tutti gli operatori, con la nota che spiega cosa fare;
 *   2. il WhatsApp admin `nexi_payment_received_admin` (stesso del pagamento
 *      normale): avvisa che sono entrati soldi su quella prenotazione.
 * Best-effort: un errore qui non deve far ritentare Nexi all'infinito.
 */
const ALLARME_PAGAMENTO_DA_VERIFICARE = 'pag_pagamento_verificare';

async function allarmePagamentoTardivo(p: {
    bookingId: string | null; orderId: string; importoEur: number;
    cliente: string; veicolo: string; nota: string;
}): Promise<void> {
    const importo = p.importoEur.toFixed(2);
    const ref = p.bookingId ? `DR7-${p.bookingId.substring(0, 8).toUpperCase()}` : 'senza prenotazione';
    try {
        const { error } = await supabase.from('alarm_events').insert({
            alarm_id: ALLARME_PAGAMENTO_DA_VERIFICARE,
            booking_id: p.bookingId,
            entita: `${p.cliente}${p.veicolo ? ' — ' + p.veicolo : ''} — €${importo} — ordine Nexi ${p.orderId}`,
            priority: 'urgente',
            stato: 'aperto',
            triggered_at: new Date().toISOString(),
            nota: `${p.nota} (ordine ${p.orderId}, ${ref})`,
        });
        // 23505 = c'e' gia' un allarme aperto per questa prenotazione: basta quello.
        if (error && error.code !== '23505') {
            console.error('[nexi-payment-callback] Allarme pagamento tardivo non creato:', error.message);
        }
    } catch (e) {
        console.error('[nexi-payment-callback] Allarme pagamento tardivo fallito:', e);
    }
    try {
        await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/send-whatsapp-notification`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                notifyAdmin: true,
                templateKey: 'nexi_payment_received_admin',
                templateVars: {
                    '{customer_name}': p.cliente,
                    '{amount}': importo,
                    '{booking_id}': ref,
                    '{vehicle_name}': p.veicolo || 'N/A',
                },
            }),
        });
    } catch (e) {
        console.warn('[nexi-payment-callback] WhatsApp admin pagamento tardivo fallito (non bloccante):', e);
    }
}

async function fetchNexiOperationDetails(operationId: string): Promise<any> {
    try {
        const res = await fetch(`${NEXI_BASE_URL}/operations/${operationId}`, {
            headers: {
                'X-Api-Key': NEXI_API_KEY,
                'Correlation-Id': randomUUID()
            }
        });
        if (res.ok) {
            const data = await res.json();
            console.log('[nexi-payment-callback] Operation details:', JSON.stringify(data).substring(0, 500));
            return data;
        }
        console.warn('[nexi-payment-callback] Failed to fetch operation:', res.status);
    } catch (e) {
        console.warn('[nexi-payment-callback] Error fetching operation:', e);
    }
    return null;
}

/**
 * Chiede a Nexi l'esito REALE di un ordine.
 *
 * Serve perche' questa function e' un endpoint pubblico non firmato: senza
 * questo controllo bastava una POST con `result: 'OK'` per marcare pagata una
 * prenotazione e far partire il WhatsApp di conferma pagamento.
 *
 *   'paid'    → Nexi conferma un'operazione autorizzata/eseguita
 *   'not_paid'→ Nexi risponde e l'ordine NON risulta incassato
 *   'unknown' → non si e' potuto chiedere (chiave assente, API giu', 5xx):
 *               il chiamante NON deve declassare un pagamento che potrebbe
 *               essere vero, deve far ritentare la notifica.
 */
async function verificaOrdineSuNexi(orderId: string): Promise<'paid' | 'not_paid' | 'unknown'> {
    if (!NEXI_API_KEY) {
        console.error('[nexi-payment-callback] NEXI_API_KEY assente — impossibile verificare l\'ordine');
        return 'unknown';
    }
    const esitiPagati = ['AUTHORIZED', 'EXECUTED'];
    const pagato = (e: unknown) => esitiPagati.includes(String(e || '').toUpperCase());
    try {
        const res = await fetch(`${NEXI_BASE_URL}/orders/${encodeURIComponent(orderId)}`, {
            headers: { 'X-Api-Key': NEXI_API_KEY, 'Correlation-Id': randomUUID() }
        });
        // 404 = ordine inesistente su Nexi: notifica falsa o link mai pagato.
        if (res.status === 404) return 'not_paid';
        if (!res.ok) {
            console.warn(`[nexi-payment-callback] Verifica ordine ${orderId}: HTTP ${res.status}`);
            return 'unknown';
        }
        const data: any = await res.json();
        if (pagato(data?.operationResult) || pagato(data?.orderStatus?.lastOperationResult)) return 'paid';
        // Un ordine puo' avere piu' tentativi: basta un'autorizzazione riuscita.
        if (Array.isArray(data?.operations)) {
            const ok = data.operations.some((o: any) => pagato(o?.operationResult)
                && ['AUTHORIZATION', 'CAPTURE', 'CARD_VERIFICATION', 'VERIFY'].includes(String(o?.operationType || '').toUpperCase()));
            if (ok) return 'paid';
        }
        console.warn(`[nexi-payment-callback] Ordine ${orderId} non risulta incassato su Nexi:`, JSON.stringify(data).substring(0, 300));
        return 'not_paid';
    } catch (e) {
        console.warn(`[nexi-payment-callback] Verifica ordine ${orderId} fallita:`, e);
        return 'unknown';
    }
}

// BIN lookup to determine card type (credit/debit/prepaid) and brand
// (visa/mastercard/etc). Delegata al helper condiviso che ha:
//   1) tabella locale di prefissi IT (Intesa/Unicredit/Postepay/Nexi/Revolut...)
//   2) fallback a binlist.net (free, rate-limitato, fallisce spesso silenziosamente)
// Senza la tabella locale, lookup.binlist.net torna 429 e nexi_card_type
// rimane vuoto → badge credit/debit invisibile sul NexiTab.
async function lookupBin(bin: string): Promise<{ type: string; brand: string } | null> {
    const r = await lookupBinShared(bin);
    if (!r) return null;
    console.log('[nexi-payment-callback] BIN lookup:', { bin, type: r.type, brand: r.brand });
    return { type: r.type, brand: r.brand };
}

// 09/10/2026: numero mascherato, circuito e tipo della carta di un pagamento,
// letti da Nexi. Senza questi campi la carta finiva sulla scheda cliente come
// "Mastercard" senza numero e non si poteva capire se due carte erano la
// stessa (caso Michele Concas: 5 voci, in realta' 2 carte).
async function leggiCartaNexi(operationId: string, orderId: string, paymentCircuit: string): Promise<Record<string, string>> {
    const card = await fetchNexiCardInfo(NEXI_API_KEY, { operationId, orderId });
    if (!card) return {};
    const bin = card.bin
        || (card.maskedPan && /^\d{6}/.test(card.maskedPan.trim()) ? card.maskedPan.trim().substring(0, 6) : '');
    const binResult = bin && bin.length >= 4 ? await lookupBin(bin) : null;
    return {
        nexi_card_masked_pan: card.maskedPan,
        nexi_card_circuit: card.circuit || paymentCircuit || '',
        nexi_card_type: card.cardType || binResult?.type || '',
        nexi_card_brand: binResult?.brand || card.circuit || paymentCircuit || '',
        nexi_card_bin: bin || '',
        nexi_card_updated: new Date().toISOString(),
    };
}

const handler: Handler = async (event) => {
    const headers = {
        'Access-Control-Allow-Origin': getCorsOrigin(event.headers.origin),
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 200, headers, body: '' };
    }

    try {
        console.log('[nexi-payment-callback] Received:', event.body);

        // Parse callback (Nexi sends JSON or URL-encoded)
        let callbackData: any;
        if (event.headers['content-type']?.includes('application/json')) {
            callbackData = JSON.parse(event.body || '{}');
        } else {
            const params = new URLSearchParams(event.body || '');
            callbackData = Object.fromEntries(params.entries());
        }

        // Nexi Pay by Link v2 sends nested format: { operation: { orderId, operationResult, ... } }
        // Nexi hosted payment sends flat format: { orderId, result, resultCode, ... }
        const op = callbackData.operation || {};
        const orderId = callbackData.orderId || op.orderId;
        const operationId = callbackData.operationId || op.operationId;
        const transactionId = callbackData.transactionId || op.paymentEndToEndId;
        const result = callbackData.result || op.operationResult;
        const resultCode = callbackData.resultCode;
        const authorizationCode = callbackData.authorizationCode || op.additionalData?.authorizationCode;
        // Use whatever contractId Nexi returns; otherwise fall back to the
        // orderId we sent — your Nexi merchant has gateway-level
        // auto-tokenization, so every successful payment registers the card
        // under the orderId. That's why MIT charges work even on past
        // pay-by-link orders that never explicitly requested tokenization.
        const contractId = callbackData.contractId
            || op.additionalData?.contractId
            || op.additionalData?.recurringContractId
            || callbackData.recurringContractId
            || orderId;
        const paymentCircuit = callbackData.paymentCircuit || op.paymentCircuit || op.additionalData?.paymentCircuit || '';
        const paymentInstrument = callbackData.paymentInstrument || op.paymentInstrument || '';

        console.log('[nexi-payment-callback] Parsed:', { orderId, result, resultCode, authorizationCode, operationId, paymentCircuit, paymentInstrument, raw_keys: Object.keys(callbackData), raw_op_keys: Object.keys(op) });

        if (!orderId) {
            return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing orderId' }) };
        }

        // Esito dichiarato dalla notifica. NON basta: questo endpoint e'
        // pubblico e senza firma, quindi un POST qualsiasi con
        // {orderId, result:'OK'} marcherebbe pagata una prenotazione e farebbe
        // partire il WhatsApp "pagato" senza un centesimo incassato.
        const claimedSuccess = result === 'OK' || result === 'AUTHORIZED' || result === 'EXECUTED' || resultCode === '00';

        // L'unica fonte di verita' e' Nexi: si interroga l'ordine
        // server-to-server prima di considerare incassato qualsiasi importo.
        const verifica = await verificaOrdineSuNexi(orderId);
        if (claimedSuccess && verifica === 'unknown') {
            // Nexi non raggiungibile: NON si declassa un pagamento che potrebbe
            // essere vero (declassarlo farebbe ripartire un link a chi ha gia'
            // pagato). Si risponde 5xx cosi' Nexi ritenta la notifica.
            console.error(`[nexi-payment-callback] Verifica ordine ${orderId} non riuscita — rispondo 503 per far ritentare Nexi`);
            return { statusCode: 503, headers, body: JSON.stringify({ error: 'Order verification unavailable — retry' }) };
        }
        const isSuccess = claimedSuccess && verifica === 'paid';
        if (claimedSuccess && !isSuccess) {
            console.warn(`[nexi-payment-callback] Notifica dichiara pagato ma Nexi NON conferma l'ordine ${orderId} — trattato come NON pagato`);
        }

        // Find the nexi_transaction by order_id
        const { data: transaction } = await supabase
            .from('nexi_transactions')
            .select('id, order_id, booking_id, amount_cents, customer_email, contract_id, metadata, description, status, created_at')
            .eq('order_id', orderId)
            .single();

        if (!transaction) {
            console.error('[nexi-payment-callback] Transaction not found for order:', orderId);
            return { statusCode: 404, headers, body: JSON.stringify({ error: 'Transaction not found' }) };
        }

        // Idempotency: if transaction already processed, return success without re-processing
        // 01/10/2026: anche 'expired_late_payment' e' finale (allarme gia'
        // aperto, decide lo staff): una ri-notifica Nexi non deve rimandare
        // il WhatsApp admin ne' rivalutare il pagamento.
        if (transaction.status === 'completed' || transaction.status === 'failed' || transaction.status === 'expired_late_payment') {
            console.log(`[nexi-payment-callback] Transaction ${orderId} already processed (status: ${transaction.status}). Skipping.`);
            return { statusCode: 200, headers, body: JSON.stringify({ success: true, already_processed: true, status: transaction.status }) };
        }

        // ─── EXPIRY VALIDATION ────────────────────────────────────────
        // 01/10/2026: prima ogni pagamento oltre 1h05 dalla creazione del link
        // veniva SCARTATO (`expired_late_payment`): Nexi aveva gia' addebitato
        // la carta, la prenotazione restava non pagata e nessuno rimborsava
        // (8 casi reali). Il link su Nexi resta pagabile fino al giorno dopo
        // (Nexi accetta solo una DATA di scadenza), quindi il pagamento tardivo
        // capita. Ora: denaro confermato da Nexi = si registra, marcato
        // `pagamento_tardivo`. Si ferma SOLO se la prenotazione e' annullata o
        // gia' saldata per altra via: allora resta `expired_late_payment` e
        // si apre l'allarme staff. Mai rimborsi automatici da qui.
        // La regola dell'1h resta per la UI e per la rigenerazione del link.
        const expiresAtStr = transaction.metadata?.payment_link_expires_at || transaction.metadata?.link_expires_at;
        let esitoTardivo: EsitoPagamentoTardivo = { tipo: 'nei_tempi' };
        // Link sostituito da uno piu' recente ma pagato lo stesso: va
        // controllato anche dentro l'ora (il debito puo' essere gia' saldato).
        const linkSostituito = transaction.status === 'superseded';
        if (isSuccess && (expiresAtStr || linkSostituito)) {
            const adesso = new Date();
            const scopoTardivo = scopoPagamento(transaction);
            let prenotazioneTardivo: any = null;
            const scaduto = !!expiresAtStr && adesso.getTime() > new Date(expiresAtStr).getTime() + TOLLERANZA_SCADENZA_MS;
            if ((scaduto || linkSostituito) && transaction.booking_id) {
                const { data } = await supabase
                    .from('bookings')
                    .select('id, customer_name, vehicle_name, status, payment_status, payment_method, price_total, amount_paid, booking_details')
                    .eq('id', transaction.booking_id)
                    .maybeSingle();
                prenotazioneTardivo = data;
            }
            esitoTardivo = decidiPagamentoTardivo({
                pagatoSuNexi: isSuccess,
                scadenzaLink: expiresAtStr,
                adesso,
                scopo: scopoTardivo,
                haPrenotazione: !!transaction.booking_id,
                prenotazione: prenotazioneTardivo,
                linkSostituito,
            });

            if (esitoTardivo.tipo === 'blocca') {
                console.warn(`[nexi-payment-callback] PAGAMENTO TARDIVO NON APPLICATO — order ${orderId} (${esitoTardivo.motivo}, ${esitoTardivo.secondiRitardo}s dopo la scadenza ${expiresAtStr})`);
                // Transazione NON completata: la prenotazione non si tocca.
                await supabase.from('nexi_transactions').update({
                    status: 'expired_late_payment',
                    transaction_id: transactionId || operationId || null,
                    metadata: {
                        ...(transaction.metadata || {}),
                        callback_result: result,
                        result_code: resultCode,
                        authorization_code: authorizationCode,
                        operation_id: operationId,
                        late_payment_at: adesso.toISOString(),
                        expired_at: expiresAtStr,
                        seconds_late: esitoTardivo.secondiRitardo,
                        pagamento_tardivo: true,
                        pagamento_tardivo_motivo: esitoTardivo.motivo,
                        pagamento_tardivo_nota: esitoTardivo.nota,
                        rimborso_manuale_da_valutare: true,
                    },
                    updated_at: adesso.toISOString()
                }).eq('id', transaction.id);

                await allarmePagamentoTardivo({
                    bookingId: transaction.booking_id,
                    orderId,
                    importoEur: transaction.amount_cents / 100,
                    cliente: prenotazioneTardivo?.customer_name || transaction.metadata?.customer_name || transaction.customer_email || 'N/A',
                    veicolo: prenotazioneTardivo?.vehicle_name || '',
                    nota: esitoTardivo.nota,
                });
                return { statusCode: 200, headers, body: JSON.stringify({ status: 'expired_late_payment', motivo: esitoTardivo.motivo, message: 'Pagamento tardivo non applicato — allarme staff aperto' }) };
            }
            if (esitoTardivo.tipo === 'accetta_tardivo') {
                console.warn(`[nexi-payment-callback] PAGAMENTO TARDIVO ACCETTATO — order ${orderId}, ${esitoTardivo.secondiRitardo}s dopo la scadenza ${expiresAtStr}`);
            }
        }

        // Detect payment purpose from metadata or description
        // Una penale/danno non e' mai un saldo del noleggio: vedi utils/scopoPagamento.
        const paymentPurpose = scopoPagamento(transaction);
        const isDanniPenali = paymentPurpose === 'danni' || paymentPurpose === 'penali' || paymentPurpose === 'danni_penali';
        const isExtension = paymentPurpose === 'extension';
        const isTopup = paymentPurpose === 'booking_topup';

        console.log(`[nexi-payment-callback] Payment purpose: ${paymentPurpose}, isDanniPenali: ${isDanniPenali}, isExtension: ${isExtension}, isTopup: ${isTopup}`);

        // Update transaction status (preserve original metadata)
        await supabase.from('nexi_transactions').update({
            status: isSuccess ? 'completed' : 'failed',
            transaction_id: transactionId || operationId || null,
            contract_id: contractId || transaction.contract_id,
            metadata: {
                ...(transaction.metadata || {}),
                callback_result: result,
                result_code: resultCode,
                authorization_code: authorizationCode,
                operation_id: operationId,
                contract_id: contractId,
                payment_circuit: paymentCircuit,
                payment_instrument: paymentInstrument,
                // 01/10/2026: pagato dopo la scadenza del link ma accettato.
                ...(esitoTardivo.tipo === 'accetta_tardivo' ? {
                    pagamento_tardivo: true,
                    pagamento_tardivo_nota: esitoTardivo.nota,
                    seconds_late: esitoTardivo.secondiRitardo,
                    expired_at: expiresAtStr,
                } : {}),
            },
            updated_at: new Date().toISOString()
        }).eq('id', transaction.id);

        // ── CAUZIONE INCASSO via link (2026-07-18) ─────────────────────────
        // Il link INCASSO (pay-by-link con paymentPurpose 'cauzione') addebita
        // DAVVERO la cauzione. Al pagamento riuscito marchiamo la cauzione come
        // Incassata e chiediamo l'IBAN per il rimborso (come il flusso manuale
        // "INCASSA"). Short-circuit: le cauzioni non usano booking_id, quindi non
        // rientrano nei rami danni/extension/booking piu' sotto.
        const cauzioneIdCb = transaction.metadata?.cauzione_id;
        if (paymentPurpose === 'cauzione' && cauzioneIdCb) {
            if (isSuccess) {
                const amountEur = (transaction.amount_cents / 100);
                // Solo se non era gia' Incassata: un secondo callback Nexi non
                // deve rimandare i messaggi al cliente.
                const { data: incassate } = await supabase.from('cauzioni').update({
                    stato: 'Incassata',
                    data_incasso: new Date().toISOString(),
                    nexi_transaction_id: transactionId || operationId || null,
                    note: `Incassata via link pagamento — €${amountEur.toFixed(2)} — OpId: ${operationId || 'N/A'}`,
                    updated_at: new Date().toISOString(),
                }).eq('id', cauzioneIdCb).or('stato.is.null,stato.neq.Incassata').select('id, cliente_id, importo, riferimento_contratto_id, veicolo_id');
                console.log(`[nexi-payment-callback] Cauzione ${cauzioneIdCb} marcata Incassata via link`);
                const cauzione = incassate?.[0];
                if (cauzione) {
                    try {
                        await notificaCauzioneIncassataViaLink(cauzione);
                    } catch (e) {
                        console.error('[nexi-payment-callback] Messaggi cauzione incassata falliti (non bloccante):', e);
                    }
                }
            }
            return { statusCode: 200, headers, body: JSON.stringify({ success: true, status: isSuccess ? 'cauzione_incassata' : 'cauzione_payment_failed' }) };
        }

        // ── CAMBIO CARTA DI UN PIANO A RATE (11/12/2026) ──────────────────
        // Link di VERIFICA a 0 euro (rate-cambia-carta): nessun incasso. Carta
        // verificata = va sulla scheda del cliente (dall'id cliente salvato
        // nel link, mai per nome o email) e sulle rate non pagate del piano.
        // Si esce subito: non e' un pagamento, nessuna prenotazione si tocca.
        if (paymentPurpose === 'cambio_carta_rate') {
            const pianoIdCb = transaction.metadata?.piano_id;
            if (isSuccess && contractId && pianoIdCb) {
                try {
                    const carta = await leggiCartaNexi(operationId, transaction.order_id, paymentCircuit);
                    const etichetta = [carta.nexi_card_masked_pan, carta.nexi_card_circuit].filter(Boolean).join(' · ') || null;
                    const custIdCb = transaction.metadata?.customer_id;
                    if (custIdCb) {
                        const { data: cust } = await supabase.from('customers_extended').select('id, metadata').eq('id', custIdCb).maybeSingle();
                        if (cust) {
                            await supabase.from('customers_extended').update({
                                metadata: applyTokenizedCardUpdate(cust.metadata, {
                                    nexi_contract_id: contractId, nexi_contract_updated: new Date().toISOString(), ...carta,
                                }),
                                updated_at: new Date().toISOString(),
                            }).eq('id', cust.id);
                        }
                    }
                    await applicaCartaAlPiano(supabase, pianoIdCb, contractId, etichetta);
                    await avvisaCartaAggiornata(supabase, pianoIdCb, etichetta);
                    console.log(`[nexi-payment-callback] Piano ${pianoIdCb}: nuova carta ${contractId} (${etichetta || 'senza numero'})`);
                } catch (e) {
                    console.error('[nexi-payment-callback] Cambio carta rate non applicato:', e);
                }
            }
            return { statusCode: 200, headers, body: JSON.stringify({ success: true, status: isSuccess ? 'carta_verificata' : 'carta_non_verificata' }) };
        }

        // ── RATA DI UN PAGAMENTO A RATE (11/12/2026) ──────────────────────
        // Pagata: rata segnata, importo pagato della prenotazione aggiornato e
        // fattura della sola rata (utils/rate.ts). Rifiutata: niente link di
        // ripresa da qui, il nuovo link lo manda rate-prelievo-cron il giorno
        // dopo. In ogni caso si esce: una rata non e' mai il saldo del noleggio.
        if (paymentPurpose === 'rata') {
            const rataIdCb = transaction.metadata?.rata_id;
            if (isSuccess && rataIdCb) {
                try {
                    const segnata = await registraRataPagata(supabase, rataIdCb, { orderId, con: 'link' });
                    if (!segnata) {
                        console.warn(`[nexi-payment-callback] Rata ${rataIdCb} gia' pagata o annullata — ordine ${orderId}`);
                        await allarmePagamentoTardivo({
                            bookingId: transaction.booking_id, orderId, importoEur: transaction.amount_cents / 100,
                            cliente: transaction.metadata?.customer_name || transaction.customer_email || 'N/A', veicolo: '',
                            nota: "Rata pagata col link ma risultava gia' pagata o annullata. Possibile doppio incasso: verificare e rimborsare a mano.",
                        });
                    }
                } catch (e) {
                    console.error('[nexi-payment-callback] Rata non registrata:', e);
                }
            }
            // La carta usata per pagare la rata col link va sulla scheda del
            // cliente (stessa regola del saldo): il link chiede la
            // tokenizzazione, cosi' la carta resta addebitabile per le rate dopo.
            // Scheda trovata SOLO dall'id cliente della prenotazione.
            if (isSuccess && contractId && transaction.booking_id) {
                try {
                    const { data: bRata } = await supabase.from('bookings').select('booking_details').eq('id', transaction.booking_id).maybeSingle();
                    const d = bRata?.booking_details || {};
                    const custIdRata = d.customer?.customerId || d.customer?.id || d.customer_id;
                    if (custIdRata) {
                        const { data: custRata } = await supabase.from('customers_extended').select('id, metadata').eq('id', custIdRata).maybeSingle();
                        if (custRata) {
                            const cartaRata = await leggiCartaNexi(operationId, transaction.order_id, paymentCircuit);
                            await supabase.from('customers_extended').update({
                                metadata: applyTokenizedCardUpdate(custRata.metadata, {
                                    nexi_contract_id: contractId, nexi_contract_updated: new Date().toISOString(), ...cartaRata,
                                    ...(transaction.metadata?.tokenization_requested === false ? { nexi_card_non_addebitabile: true } : {}),
                                }),
                                updated_at: new Date().toISOString(),
                            }).eq('id', custRata.id);
                        }
                    } else {
                        console.warn(`[nexi-payment-callback] Rata ${transaction.metadata?.rata_id}: prenotazione senza id cliente, carta non salvata sulla scheda`);
                    }
                    if (transaction.metadata?.tokenization_requested !== false) {
                        await collegaCartaAlleRate(supabase, transaction.booking_id, contractId);
                    }
                } catch (e) {
                    console.error('[nexi-payment-callback] Carta della rata non salvata (non bloccante):', e);
                }
            }
            return { statusCode: 200, headers, body: JSON.stringify({ success: true, status: isSuccess ? 'rata_pagata' : 'rata_rifiutata' }) };
        }

        // ── AUTO-RESEND FRESH PAY-BY-LINK ON PAYMENT REFUSAL ───────────────
        // Quando Nexi rifiuta un pagamento, genera e invia un link fresco al
        // cliente. Ripete ad ogni rifiuto entro una finestra di 1 ora che parte
        // dal PRIMO link generato per questa prenotazione+purpose. Dopo 1 ora
        // niente più auto-resend — l'admin interviene manualmente.
        if (!isSuccess && transaction.booking_id) {
            // Trova il primo link generato per questa prenotazione + purpose.
            // Tutte le nexi_transactions sono ordinate per created_at — la più
            // vecchia è la prima del ciclo.
            const { data: firstTx } = await supabase
                .from('nexi_transactions')
                .select('created_at')
                .eq('booking_id', transaction.booking_id)
                // 01/10/2026: payment_purpose NON e' una colonna, sta in metadata.
                // Con .eq('payment_purpose') la query andava in errore e la
                // finestra di 1h partiva sempre da QUESTA transazione.
                .eq('metadata->>payment_purpose', paymentPurpose || 'booking')
                .order('created_at', { ascending: true })
                .limit(1)
                .maybeSingle();

            const windowStartMs = firstTx?.created_at
                ? new Date(firstTx.created_at).getTime()
                : new Date(transaction.created_at).getTime();
            const elapsedMs = Date.now() - windowStartMs;
            const ONE_HOUR_MS = 60 * 60 * 1000;
            const retryCount = transaction.metadata?.auto_retry_count || 0;

            if (elapsedMs >= ONE_HOUR_MS) {
                console.log(`[nexi-payment-callback] Finestra 1h scaduta (${Math.round(elapsedMs / 60000)}min dal primo link) per booking ${transaction.booking_id} — no new link sent.`);
            } else {
                try {
                    const { data: refusedBooking } = await supabase
                        .from('bookings')
                        .select('id, customer_name, customer_phone, customer_email, vehicle_name, vehicle_plate, booking_details')
                        .eq('id', transaction.booking_id)
                        .single();

                    if (refusedBooking) {
                        const rbPhone = refusedBooking.customer_phone || refusedBooking.booking_details?.customer?.phone;
                        const rbName = refusedBooking.customer_name || refusedBooking.booking_details?.customer?.fullName || 'Cliente';
                        const rbEmail = refusedBooking.customer_email || refusedBooking.booking_details?.customer?.email || '';
                        const rbAmountEur = transaction.amount_cents / 100;
                        const rbRef = (refusedBooking.id || '').substring(0, 8).toUpperCase();
                        // 2026-05-30: causale leggibile in base al paymentPurpose.
                        // Senza questo il messaggio retry diceva sempre "Pagamento DR7"
                        // generico e il cliente non capiva se era penali, estensione,
                        // saldo, o prenotazione iniziale.
                        const causaleByPurpose: Record<string, string> = {
                            'penali': 'Penali',
                            'danni': 'Danni',
                            'danni_penali': 'Danni e Penali',
                            'extension': 'Estensione noleggio',
                            'booking_topup': 'Saldo prenotazione',
                            'booking': 'Prenotazione',
                        };
                        const rbCausale = causaleByPurpose[String(paymentPurpose || 'booking')] || 'Pagamento';
                        const rbVehicle = refusedBooking.vehicle_name || refusedBooking.booking_details?.vehicle?.name || '';
                        const rbTarga = refusedBooking.vehicle_plate || refusedBooking.booking_details?.vehicle?.targa || refusedBooking.booking_details?.vehicle?.plate || '';
                        const rbDescription = transaction.description || `${rbCausale} DR7 — ${rbVehicle || 'Prenotazione'} — ${rbName}`;

                        // Generate a fresh Pay-by-Link (1-hour expiry, same as admin flow)
                        const linkRes = await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/nexi-pay-by-link`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                bookingId: refusedBooking.id,
                                amount: rbAmountEur,
                                customerEmail: rbEmail,
                                customerName: rbName,
                                description: rbDescription,
                                expirationHours: 1,
                                paymentPurpose,
                            })
                        });
                        const linkData = await linkRes.json().catch(() => ({}));

                        if (linkRes.ok && linkData.paymentUrl) {
                            // Send WhatsApp using the existing "Richiesta Pagamento" Pro template
                            // (same message the admin-triggered Pay-by-Link flow uses)
                            if (rbPhone) {
                                // Passa tutti gli alias: il template admin-edited può usare
                                // {amount} o {total}, {link} o {payment_link}, {booking_ref}
                                // o {booking_id} — tutti risolvono allo stesso valore così
                                // niente leaka come {...} letterale nel messaggio al cliente.
                                const amountStr = rbAmountEur.toFixed(2);
                                // 2026-05-30: passa TUTTE le variabili che un template
                                // admin-edited puo' contenere. Senza queste, placeholder
                                // tipo {scadenza}, {causale}, {targa}, {veicolo} uscivano
                                // letterali nel WhatsApp al cliente (es. "Penale di €...
                                // {scadenza} ...{targa}..."). Bug riportato 30/05.
                                const retryMsg = await renderTemplate('pro_richiesta_pagamento', {
                                    customer_name: rbName,
                                    nome: (rbName || '').split(' ')[0] || 'Cliente',
                                    amount: amountStr,
                                    total: amountStr,
                                    importo: amountStr,
                                    link: linkData.paymentUrl,
                                    payment_link: linkData.paymentUrl,
                                    booking_ref: rbRef,
                                    booking_id: rbRef,
                                    // Causale leggibile del pagamento (Penali / Estensione /
                                    // Saldo prenotazione / Danni / Prenotazione)
                                    causale: rbCausale,
                                    description: rbDescription,
                                    descrizione: rbDescription,
                                    // Scadenza link (auto-retry sempre 1 ora)
                                    expiry: '1 ora',
                                    scadenza: '1 ora',
                                    // Veicolo / targa
                                    vehicle_name: rbVehicle,
                                    veicolo: rbVehicle,
                                    targa: rbTarga,
                                    plate: rbTarga,
                                });

                                if (retryMsg === null) {
                                    console.warn('[nexi-payment-callback] Template "pro_richiesta_pagamento" missing/disabled — skipping auto-retry send');
                                } else {
                                    await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/send-whatsapp-notification`, {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({
                                            customPhone: rbPhone,
                                            customMessage: retryMsg,
                                        })
                                    });

                                    // Log message send
                                    try {
                                        const minsLeft = Math.max(0, Math.round((ONE_HOUR_MS - elapsedMs) / 60000));
                                        await supabase.from('sent_messages_log').insert({
                                            customer_name: rbName,
                                            customer_phone: rbPhone,
                                            message_text: retryMsg,
                                            template_label: `Auto-retry Pay-by-Link (tentativo #${retryCount + 1}, finestra ${minsLeft}min rimanenti)`,
                                            status: 'sent',
                                        });
                                    } catch (logErr) {
                                        console.error('[nexi-payment-callback] Failed to log retry message:', logErr);
                                    }
                                }
                            }

                            // Persist retry count on the refused transaction
                            await supabase.from('nexi_transactions').update({
                                metadata: {
                                    ...(transaction.metadata || {}),
                                    auto_retry_count: retryCount + 1,
                                    auto_retry_at: new Date().toISOString(),
                                    auto_retry_link: linkData.paymentUrl,
                                }
                            }).eq('id', transaction.id);

                            const elapsedMinStr = Math.round(elapsedMs / 60000);
                            console.log(`[nexi-payment-callback] ✅ Auto-sent fresh Pay-by-Link to ${rbName} after refused payment (retry #${retryCount + 1}, ${elapsedMinStr}min dal primo link / finestra 60min)`);
                        } else {
                            console.warn('[nexi-payment-callback] Auto-retry: could not create fresh link:', linkData.error || `HTTP ${linkRes.status}`);
                        }
                    }
                } catch (retryErr) {
                    console.error('[nexi-payment-callback] Auto-retry link send failed (non-fatal):', retryErr);
                }
            }

            // Messaggi di Sistema Pro — fire on_payment_failed (es. notifica
            // admin / cliente di pagamento rifiutato). Best-effort, non blocca.
            try {
                const { triggerSystemMessageEvent } = await import('./utils/triggerSystemMessageEvent');
                const r = await triggerSystemMessageEvent({ bookingId: transaction.booking_id, event: 'on_payment_failed' });
                if (r.sent || r.errors) {
                    console.log(`[nexi-payment-callback] system messages on_payment_failed: sent=${r.sent} skipped=${r.skipped} errors=${r.errors}`);
                }
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                console.error('[nexi-payment-callback] system messages on_payment_failed trigger failed:', msg);
            }
        }

        // ── DANNI/PENALI PAYMENT ──────────────────────────────────────────
        if (isSuccess && isDanniPenali && transaction.booking_id) {
            console.log(`[nexi-payment-callback] Processing ${paymentPurpose} payment for booking ${transaction.booking_id}`);

            const { data: booking } = await supabase
                .from('bookings')
                .select('id, customer_name, customer_phone, customer_email, booking_details')
                .eq('id', transaction.booking_id)
                .single();

            if (booking) {
                const amountEur = (transaction.amount_cents / 100).toFixed(2);
                const details = booking.booking_details || {};

                // Mark matching danni/penali entries as paid.
                // amountPaid must equal what the CUSTOMER actually paid =
                // total − discount (DanniPenaliModal stores `discount` per item
                // when admin used "Prezzo finale desiderato"). Setting it to
                // the raw total leaves the booking looking under-paid forever.
                let updated = false;
                const arrayKeys = paymentPurpose === 'danni' ? ['danni'] : paymentPurpose === 'penali' ? ['penalties'] : ['danni', 'penalties'];
                // 03/10/2026: l'incasso copre le righe aperte in ordine, fino
                // all'importo pagato. Prima ogni riga aperta diventava "paid" a
                // prescindere dall'importo: un Link Parziale da Da Saldare
                // saldava tutto. Un link per l'intero carrello (DanniPenaliModal)
                // copre esattamente le righe aperte: stesso esito di prima.
                const toccate: { key: string; index: number; item: any; pagatoOra: number; saldataDaZero: boolean }[] = [];
                let residuoCent = transaction.amount_cents;
                for (const key of arrayKeys) {
                    const items = details[key] || [];
                    for (const [index, item] of items.entries()) {
                        if (residuoCent <= 0) break;
                        const aperta = item.paymentStatus === 'nexi_pay_by_link' || item.paymentStatus === 'pending'
                            || item.paymentStatus === 'partial' || !item.paymentStatus;
                        if (!aperta) continue;
                        const itemTotal = item.total || (item.amount || 0) * (item.quantity || 1);
                        const itemDiscount = Number(item.discount) || 0;
                        const effettivoCent = Math.round((itemTotal - itemDiscount) * 100);
                        const giaPagatoCent = item.paymentStatus === 'partial' ? Math.round((Number(item.amountPaid) || 0) * 100) : 0;
                        const dovutoCent = Math.max(0, effettivoCent - giaPagatoCent);
                        if (dovutoCent <= 0) continue;
                        const ora = Math.min(residuoCent, dovutoCent);
                        residuoCent -= ora;
                        const pagatoCent = giaPagatoCent + ora;
                        // Lo sconto del carrello e' ripartito riga per riga con
                        // arrotondamento: qualche centesimo di scarto = saldata.
                        const saldata = pagatoCent >= effettivoCent - 5;
                        item.paymentStatus = saldata ? 'paid' : 'partial';
                        item.paymentMethod = 'Nexi Pay by Link';
                        item.amountPaid = (saldata ? effettivoCent : pagatoCent) / 100;
                        item.paidAt = new Date().toISOString();
                        toccate.push({ key, index, item, pagatoOra: ora / 100, saldataDaZero: giaPagatoCent === 0 && saldata });
                        updated = true;
                    }
                }

                if (updated) {
                    await supabase.from('bookings').update({
                        booking_details: {
                            ...details,
                            nexi_transaction_id: transactionId || operationId,
                            nexi_contract_id: contractId,
                        }
                    }).eq('id', booking.id);
                    console.log(`[nexi-payment-callback] Marked ${paymentPurpose} as paid in booking_details`);
                }

                // Generate penalty/danni fattura — solo per quello che QUESTO
                // incasso ha coperto (prima rientravano anche righe gia' pagate
                // con un link precedente). Righe saldate per intero: prezzo
                // pieno + sconto aggregato (generate-penalty-invoice aggiunge
                // la riga Sconto). Acconti: la riga vale l'importo incassato.
                try {
                    const custId = details.customer?.customerId || details.customer?.id || details.customer_id;
                    const allItems: { label: string; amount: number; quantity: number }[] = [];
                    const voci: { key: string; index: number; importo: number }[] = [];
                    let aggregateDiscount = 0;
                    for (const t of toccate) {
                        const etichetta = t.item.label || (t.key === 'danni' ? 'Danno' : 'Penale');
                        // 14/10/2026: voce gia' fatturata (in tutto o in parte)
                        // prima del pagamento: si fattura solo quel che il
                        // pagato supera il fatturato, mai di nuovo il totale.
                        const fatturato = giaFatturato(t.item);
                        if (fatturato > 0) {
                            const quota = Math.min(daFatturare(t.item),
                                Math.max(0, Math.round(((Number(t.item.amountPaid) || 0) - fatturato) * 100) / 100));
                            if (quota > 0) {
                                allItems.push({ label: `${etichetta} (${t.item.paymentStatus === 'paid' ? 'saldo' : 'acconto'})`, amount: quota, quantity: 1 });
                                voci.push({ key: t.key, index: t.index, importo: quota });
                            }
                            continue;
                        }
                        voci.push({ key: t.key, index: t.index, importo: t.saldataDaZero ? nettoVoce(t.item) : t.pagatoOra });
                        if (t.saldataDaZero) {
                            const itemTotal = t.item.total || (t.item.amount || 0) * (t.item.quantity || 1);
                            allItems.push({ label: etichetta, amount: itemTotal, quantity: 1 });
                            aggregateDiscount += Number(t.item.discount) || 0;
                        } else {
                            allItems.push({ label: `${etichetta} (acconto)`, amount: t.pagatoOra, quantity: 1 });
                        }
                    }
                    // Use all items that were just marked paid
                    if (allItems.length === 0 && toccate.length > 0) {
                        console.log(`[nexi-payment-callback] ${paymentPurpose}: voci gia' fatturate prima del pagamento, nessuna nuova fattura`);
                    } else {
                    if (allItems.length === 0) {
                        // Fallback: create a single item from the transaction amount
                        allItems.push({ label: paymentPurpose === 'danni' ? 'Danni' : 'Penali', amount: transaction.amount_cents / 100, quantity: 1 });
                    }

                    const invoiceRes = await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/generate-penalty-invoice`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.ADMIN_API_TOKEN || ''}` },
                        body: JSON.stringify({
                            bookingId: booking.id,
                            customerId: custId,
                            items: allItems,
                            discountAmount: aggregateDiscount > 0 ? Math.round(aggregateDiscount * 100) / 100 : undefined,
                            type: paymentPurpose,
                            paymentStatus: 'paid',
                            voci,
                        })
                    });
                    const invoiceData = await invoiceRes.json();
                    if (invoiceRes.ok) {
                        console.log(`[nexi-payment-callback] ✅ Fattura ${paymentPurpose} generata: ${invoiceData.invoice?.numero_fattura || 'N/A'}`);
                    } else {
                        console.error(`[nexi-payment-callback] ❌ Fattura ${paymentPurpose} failed:`, invoiceData.error || invoiceData.message);
                    }
                    }
                } catch (invErr) {
                    console.error(`[nexi-payment-callback] Fattura ${paymentPurpose} error:`, invErr);
                }

                // Save contractId on customer
                if (contractId) {
                    // 09/10/2026: anche il saldo salva il numero della carta,
                    // e cerca la scheda prima per id cliente (come il
                    // pagamento principale): senza email la carta non arrivava
                    // mai sulla scheda.
                    const cartaTopup = await leggiCartaNexi(operationId, transaction.order_id, paymentCircuit);
                    if (Object.keys(cartaTopup).length > 0) {
                        await supabase.from('nexi_transactions').update({
                            metadata: { ...(transaction.metadata || {}), ...cartaTopup },
                            updated_at: new Date().toISOString(),
                        }).eq('id', transaction.id);
                    }
                    const aggiornamentoCarta = {
                        nexi_contract_id: contractId, nexi_contract_updated: new Date().toISOString(), ...cartaTopup,
                        ...(transaction.metadata?.tokenization_requested === false ? { nexi_card_non_addebitabile: true } : {}),
                    };
                    const topupCustId = booking.booking_details?.customer?.customerId || booking.booking_details?.customer?.id || booking.booking_details?.customer_id;
                    let salvataSuScheda = false;
                    if (topupCustId) {
                        const { data: custById } = await supabase.from('customers_extended').select('id, metadata').eq('id', topupCustId).maybeSingle();
                        if (custById) {
                            await supabase.from('customers_extended').update({
                                metadata: applyTokenizedCardUpdate(custById.metadata, aggiornamentoCarta),
                                updated_at: new Date().toISOString()
                            }).eq('id', custById.id);
                            salvataSuScheda = true;
                        }
                    }
                    const custEmail = (booking.customer_email || transaction.customer_email || '').toLowerCase().trim();
                    if (!salvataSuScheda && custEmail) {
                        // ilike + limit(1): l'email era confrontata con eq (case
                        // sensitive) e maybeSingle() ANDAVA IN ERRORE quando due
                        // schede condividono la stessa email -> la carta non
                        // veniva mai salvata sul cliente (caso Chiara Loy).
                        const { data: byEmailRows } = await supabase
                            .from('customers_extended')
                            .select('id, metadata')
                            .ilike('email', custEmail)
                            .order('updated_at', { ascending: false })
                            .limit(1);
                        const custByEmail = byEmailRows?.[0];
                        if (custByEmail) {
                            await supabase.from('customers_extended').update({
                                metadata: applyTokenizedCardUpdate(custByEmail.metadata, aggiornamentoCarta),
                                updated_at: new Date().toISOString()
                            }).eq('id', custByEmail.id);
                        }
                    }
                }

                // Send WhatsApp confirmation (NOT a rental confirmation)
                const custPhone = booking.customer_phone || details.customer?.phone;
                if (custPhone) {
                    const custName = booking.customer_name || details.customer?.fullName || 'Cliente';
                    const customerMsg = await renderTemplate('payment_received_damages', { custName, amountEur, paymentType: paymentPurpose === 'danni' ? 'danni' : paymentPurpose === 'penali' ? 'penali' : 'danni/penali' });
                    if (customerMsg === null) {
                        console.log('[nexi-payment-callback] Template "payment_received_damages" missing/disabled — skipping send');
                    } else {
                        await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/send-whatsapp-notification`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                customPhone: custPhone,
                                customMessage: customerMsg
                            })
                        });
                    }
                }

                // Admin notification
                const NOTIFICATION_PHONE = await getAdminNotificationPhone();
                if (GREEN_API_INSTANCE_ID && GREEN_API_TOKEN && !(await whatsappFermo())) {
                    const adminMsg = await renderTemplate('payment_received_damages_admin', { customer_name: booking.customer_name, amountEur, paymentType: paymentPurpose });
                    if (adminMsg === null) {
                        console.log('[nexi-payment-callback] Template "payment_received_damages_admin" missing/disabled — skipping send');
                    } else {
                        await fetch(`https://api.greenapi.com/waInstance${GREEN_API_INSTANCE_ID}/sendMessage/${GREEN_API_TOKEN}`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                chatId: `${NOTIFICATION_PHONE}@c.us`,
                                message: adminMsg
                            })
                        });

                        // Log to sent_messages_log
                        try {
                            await supabase.from('sent_messages_log').insert({
                                customer_name: booking.customer_name || 'N/A',
                                customer_phone: NOTIFICATION_PHONE,
                                message_text: adminMsg,
                                template_label: `Payment Confirmation Admin (${paymentPurpose})`,
                                status: 'sent',
                            });
                        } catch (logErr) {
                            console.error('Failed to log message:', logErr);
                        }
                    }
                }
            }

            // NO contract, NO booking confirmation — just danni/penali
            return { statusCode: 200, headers, body: JSON.stringify({ success: true, status: 'danni_penali_paid' }) };
        }

        // ── EXTENSION PAYMENT ────────────────────────────────────────────
        if (isSuccess && isExtension && transaction.booking_id) {
            const { data: booking } = await supabase
                .from('bookings')
                .select('id, customer_name, customer_phone, customer_email, vehicle_name, booking_details, payment_status')
                .eq('id', transaction.booking_id)
                .single();

            if (booking) {
                const amountEur = (transaction.amount_cents / 100).toFixed(2);
                console.log(`[nexi-payment-callback] Extension payment received — €${amountEur} for booking ${booking.id}`);

                // Mark the latest pending extension as paid in booking_details
                const details = booking.booking_details || {};
                const extensions = details.extension_history || [];
                let markedPaid = false;
                for (const ext of extensions) {
                    if (ext.payment_status === 'pending' || ext.payment_status === 'nexi_pay_by_link') {
                        ext.payment_status = 'paid';
                        ext.payment_method = 'Nexi Pay by Link';
                        ext.paid_at = new Date().toISOString();
                        markedPaid = true;
                        break; // Mark only the first pending extension
                    }
                }

                if (markedPaid) {
                    await supabase.from('bookings').update({
                        booking_details: {
                            ...details,
                            extension_history: extensions,
                            nexi_extension_paid_at: new Date().toISOString(),
                        }
                    }).eq('id', booking.id);
                    console.log(`[nexi-payment-callback] Extension marked as paid in booking_details`);
                    // 01/10/2026: estensione pagata = gli altri link estensione in attesa sono superati.
                    await sostituisciLinkInAttesa(supabase, {
                        bookingId: booking.id, scopi: ['extension'], escludiId: transaction.id,
                        sostituitoDa: orderId, motivo: 'estensione pagata via Nexi',
                    });
                }

                // 2026-05-30: SECONDA PRENOTAZIONE collegata (estensione con
                // cambio auto). Quando l'estensione crea una booking separata
                // (booking_details.parent_booking_id presente), QUELLA riga È
                // l'estensione: l'intero price_total corrisponde all'importo
                // del link. Qui non c'è una extension_history da marcare, quindi
                // flippiamo direttamente la riga a "paid" così il pagamento del
                // suo link la salda automaticamente (prima restava "in attesa di
                // pagamento" per sempre nonostante il pagamento ricevuto).
                if (details.parent_booking_id && booking.payment_status !== 'paid') {
                    await supabase.from('bookings').update({
                        payment_status: 'paid',
                        status: 'confirmed',
                        amount_paid: transaction.amount_cents,
                        updated_at: new Date().toISOString(),
                        booking_details: {
                            ...details,
                            amountPaid: transaction.amount_cents,
                            nexi_paid_at: new Date().toISOString(),
                            paymentStatus: 'paid',
                        }
                    }).eq('id', booking.id);
                    console.log(`[nexi-payment-callback] Child extension booking ${booking.id} marked PAID (parent ${details.parent_booking_id})`);
                }

                // Generate fattura for EXTENSION AMOUNT ONLY (not full booking).
                // Verifichiamo la risposta — prima era fire-and-forget e i
                // fallimenti silenziosi facevano sparire la fattura senza che
                // nessuno se ne accorgesse.
                try {
                    const extensionAmountEur = transaction.amount_cents / 100;
                    const invRes = await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/generate-invoice-from-booking`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.ADMIN_API_TOKEN || ''}` },
                        // 2026-09-01: chiave di idempotenza. Nexi ripete il callback
                        // finche' non riceve un 200, e ogni ripetizione emetteva
                        // un'altra fattura di estensione: l'identita' del pagamento
                        // e' l'ordine, quindi la seconda chiamata ritrova la prima.
                        body: JSON.stringify({
                            bookingId: booking.id,
                            includeIVA: true,
                            extensionAmount: extensionAmountEur,
                            idempotencyKey: `nexi:${transaction.order_id}`,
                        })
                    });
                    if (invRes.ok) {
                        console.log(`[nexi-payment-callback] Extension fattura generated — €${amountEur}`);
                    } else {
                        const errBody = await invRes.text().catch(() => '');
                        console.error(`[nexi-payment-callback] Extension fattura HTTP ${invRes.status}: ${errBody.slice(0, 300)}`);
                    }
                } catch (invErr) {
                    console.error('[nexi-payment-callback] Extension fattura failed:', invErr);
                }

                // Rigenera il contratto con la NUOVA data di riconsegna +
                // re-invio firma. Senza questo il cliente paga l'estensione
                // ma il contratto firmato mostra ancora la vecchia data e
                // l'auto-fattura non aggiorna i campi durata. Stesso pattern
                // del flusso topup qui sotto.
                try {
                    // 2026-07-13: RICONDUZIONE. reconduct=true → contratto ricondotto
                    // (firma originale ristampata sulle nuove date, inviato via
                    // WhatsApp) senza nuovo link firma. Solo senza firma precedente
                    // si invia il link.
                    const contractRes = await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/generate-contract`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.ADMIN_API_TOKEN || ''}` },
                        body: JSON.stringify({ bookingId: booking.id, reconduct: true, motivo: 'estensione' })
                    });
                    if (contractRes.ok) {
                        const cd = await contractRes.json().catch(() => ({} as any));
                        if (cd?.reconducted) {
                            console.log(`[nexi-payment-callback] Estensione ricondotta senza nuova firma (booking ${booking.id}) — restamp=${cd?.signed}`);
                        } else {
                            console.log('[nexi-payment-callback] Contract regenerated after extension payment (nessuna firma precedente)');
                            const { data: contractRow } = await supabase
                                .from('contracts')
                                .select('id')
                                .eq('booking_id', booking.id)
                                .order('created_at', { ascending: false })
                                .limit(1)
                                .maybeSingle();
                            if (contractRow?.id) {
                                await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/signature-init`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ contractId: contractRow.id, bookingId: booking.id })
                                });
                                console.log('[nexi-payment-callback] Signature-init fired for extension contract');
                            }
                        }
                    } else {
                        const errBody = await contractRes.text().catch(() => '');
                        console.error(`[nexi-payment-callback] Extension contract regen HTTP ${contractRes.status}: ${errBody.slice(0, 300)}`);
                    }
                } catch (ctrErr) {
                    console.error('[nexi-payment-callback] Extension contract regen/send failed:', ctrErr);
                }

                // Send WhatsApp confirmation to customer:
                //   1. Receipt "Pagamento estensione ricevuto" (payment_received_extension)
                //   2. Conferma noleggio aggiornata (pro_conferma_noleggio) — quella
                //      che ReservationsTab.handleConfirmExtend NON manda più subito
                //      per evitare di confermare prima del pagamento. Adesso parte
                //      qui, con il booking aggiornato (nuova dropoff_date).
                const custPhone = booking.customer_phone || details.customer?.phone;
                if (custPhone) {
                    const custName = booking.customer_name || details.customer?.fullName || 'Cliente';
                    const customerMsg = await renderTemplate('payment_received_extension', { custName, amountEur });
                    if (customerMsg === null) {
                        console.log('[nexi-payment-callback] Template "payment_received_extension" missing/disabled — skipping send');
                    } else {
                        await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/send-whatsapp-notification`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                customPhone: custPhone,
                                customMessage: customerMsg
                            })
                        });
                    }

                    // Conferma noleggio aggiornata — ri-leggiamo il booking
                    // fresh dal DB così send-whatsapp-notification ha la nuova
                    // dropoff_date e il template pro_conferma_noleggio mostra
                    // le date corrette.
                    try {
                        const { data: fullBooking } = await supabase
                            .from('bookings')
                            .select('*')
                            .eq('id', booking.id)
                            .single();
                        if (fullBooking) {
                            await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/send-whatsapp-notification`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    customPhone: custPhone,
                                    booking: { ...fullBooking, isEdit: false },
                                    skipHeader: true,
                                })
                            });
                            console.log('[nexi-payment-callback] Conferma noleggio (post-extension) inviata');
                        }
                    } catch (confErr) {
                        console.error('[nexi-payment-callback] Conferma noleggio post-extension fallita:', confErr);
                    }
                }

                // Admin notification
                const NOTIFICATION_PHONE = await getAdminNotificationPhone();
                if (GREEN_API_INSTANCE_ID && GREEN_API_TOKEN && !(await whatsappFermo())) {
                    const adminMsg = await renderTemplate('payment_received_extension_admin', { customer_name: booking.customer_name, amountEur, vehicle_name: booking.vehicle_name || 'N/A' });
                    if (adminMsg === null) {
                        console.log('[nexi-payment-callback] Template "payment_received_extension_admin" missing/disabled — skipping send');
                    } else {
                        await fetch(`https://api.greenapi.com/waInstance${GREEN_API_INSTANCE_ID}/sendMessage/${GREEN_API_TOKEN}`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                chatId: `${NOTIFICATION_PHONE}@c.us`,
                                message: adminMsg
                            })
                        });

                        // Log to sent_messages_log
                        try {
                            await supabase.from('sent_messages_log').insert({
                                customer_name: booking.customer_name || 'N/A',
                                customer_phone: NOTIFICATION_PHONE,
                                message_text: adminMsg,
                                template_label: 'Payment Confirmation Admin (extension)',
                                status: 'sent',
                            });
                        } catch (logErr) {
                            console.error('Failed to log message:', logErr);
                        }
                    }
                }
            }

            // NO contract, NO booking re-confirmation — just extension
            return { statusCode: 200, headers, body: JSON.stringify({ success: true, status: 'extension_paid' }) };
        }

        // ── BOOKING TOP-UP PAYMENT ───────────────────────────────────────
        // Fired when the customer pays the delta pay-by-link the admin
        // generated after modifying a partial/paid booking upwards.
        //   - ADDS this amount to the booking's amount_paid (not overwrites)
        //   - marks status=paid if the total is now fully covered
        //   - generates a fattura for JUST this payment (delta invoice)
        //   - regenerates + sends the updated contract via WhatsApp
        if (isSuccess && isTopup && transaction.booking_id) {
            const { data: booking } = await supabase
                .from('bookings')
                .select('id, customer_name, customer_phone, customer_email, vehicle_name, vehicle_plate, service_type, service_name, appointment_date, price_total, booking_details, payment_status')
                .eq('id', transaction.booking_id)
                .single();

            if (booking) {
                const topupAmountEur = transaction.amount_cents / 100;
                const priorPaidCents = Number(booking.booking_details?.amountPaid ?? booking.booking_details?.amount_paid ?? 0) || 0;
                const newPaidCents = priorPaidCents + transaction.amount_cents;
                const fullyPaid = booking.price_total ? newPaidCents >= (booking.price_total - 1) : false;
                console.log(`[nexi-payment-callback] TOPUP €${topupAmountEur.toFixed(2)} for booking ${booking.id} — prior paid €${(priorPaidCents/100).toFixed(2)}, new paid €${(newPaidCents/100).toFixed(2)}, fully=${fullyPaid}`);

                // Update booking: status + accumulated amount_paid
                await supabase.from('bookings').update({
                    payment_status: fullyPaid ? 'paid' : 'partial',
                    amount_paid: newPaidCents,
                    status: fullyPaid ? 'confirmed' : booking.payment_status,
                    booking_details: {
                        ...booking.booking_details,
                        amountPaid: newPaidCents,
                        last_topup_amount_cents: transaction.amount_cents,
                        last_topup_at: new Date().toISOString(),
                        topup_history: [
                            ...(Array.isArray(booking.booking_details?.topup_history) ? booking.booking_details.topup_history : []),
                            { amount_cents: transaction.amount_cents, paid_at: new Date().toISOString(), nexi_order_id: transaction.order_id }
                        ],
                    }
                }).eq('id', booking.id);

                // 01/10/2026: saldo completo = i link prenotazione/saldo ancora in attesa sono superati.
                if (fullyPaid) {
                    await sostituisciLinkInAttesa(supabase, {
                        bookingId: booking.id, scopi: ['booking', 'booking_topup'], escludiId: transaction.id,
                        sostituitoDa: orderId, motivo: 'prenotazione saldata via Nexi',
                    });
                }

                // 2026-05-30: AUTO-SALDO prenotazioni FIGLIE collegate (estensione
                // con cambio auto). Il link "Saldo completo" copre il saldo del
                // genitore PIÙ il totale di ogni booking figlia (es. GLE 5→6).
                // Quando il genitore è pagato: marchiamo ogni figlia pending come
                // PAID (esce da "in attesa di pagamento") e generiamo il SUO
                // contratto (+ signature-init) così il cliente riceve il contratto
                // della macchina di quei giorni. NIENTE fattura figlia: UNA sola
                // fattura — quella del topup qui sotto — che riepiloga l'intero
                // importo. Poi riequilibriamo amount_paid del genitore.
                let settledChildrenCents = 0;
                try {
                    const { data: childBookings } = await supabase
                        .from('bookings')
                        .select('id, price_total, payment_status, booking_details')
                        .eq('booking_details->>parent_booking_id', booking.id);
                    for (const child of (childBookings || [])) {
                        const alreadyPaid = ['paid', 'succeeded', 'completed'].includes(String(child.payment_status || '').toLowerCase());
                        if (alreadyPaid) continue;
                        const childCents = Number(child.price_total) || 0;
                        if (childCents <= 0) continue;
                        settledChildrenCents += childCents;

                        await supabase.from('bookings').update({
                            payment_status: 'paid',
                            status: 'confirmed',
                            amount_paid: childCents,
                            updated_at: new Date().toISOString(),
                            booking_details: {
                                ...child.booking_details,
                                amountPaid: childCents,
                                nexi_paid_at: new Date().toISOString(),
                                paymentStatus: 'paid',
                                settled_by_parent_topup: booking.id,
                                settled_by_order_id: transaction.order_id,
                            }
                        }).eq('id', child.id);
                        console.log(`[nexi-payment-callback] Child booking ${child.id} auto-settled via parent topup (€${(childCents/100).toFixed(2)})`);

                        // Contratto figlia + signature-init. NESSUNA fattura figlia.
                        try {
                            const cRes = await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/generate-contract`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.ADMIN_API_TOKEN || ''}` },
                                body: JSON.stringify({ bookingId: child.id })
                            });
                            if (cRes.ok) {
                                const { data: cRow } = await supabase
                                    .from('contracts')
                                    .select('id')
                                    .eq('booking_id', child.id)
                                    .order('created_at', { ascending: false })
                                    .limit(1)
                                    .maybeSingle();
                                if (cRow?.id) {
                                    await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/signature-init`, {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({ contractId: cRow.id, bookingId: child.id })
                                    });
                                }
                                console.log(`[nexi-payment-callback] Child contract generated for ${child.id}`);
                            }
                        } catch (e) {
                            console.error(`[nexi-payment-callback] Child contract failed for ${child.id}:`, e);
                        }
                    }

                    if (settledChildrenCents > 0) {
                        const parentAdjustedPaid = Math.max(0, newPaidCents - settledChildrenCents);
                        const parentFullyPaid = booking.price_total ? parentAdjustedPaid >= (booking.price_total - 1) : false;
                        await supabase.from('bookings').update({
                            amount_paid: parentAdjustedPaid,
                            payment_status: parentFullyPaid ? 'paid' : 'partial',
                            booking_details: {
                                ...booking.booking_details,
                                amountPaid: parentAdjustedPaid,
                                children_settled_cents: settledChildrenCents,
                            }
                        }).eq('id', booking.id);
                        console.log(`[nexi-payment-callback] Parent ${booking.id} rebalanced to €${(parentAdjustedPaid/100).toFixed(2)} after settling €${(settledChildrenCents/100).toFixed(2)} of children`);
                    }
                } catch (childErr) {
                    console.error('[nexi-payment-callback] Child auto-settle failed:', childErr);
                }

                // UNICA fattura: copre l'intero importo del link "Saldo completo"
                // (saldo genitore + estensione/i). Le voci/descrizione le costruisce
                // generate-invoice-from-booking dal booking, spiegando cos'è.
                try {
                    await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/generate-invoice-from-booking`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.ADMIN_API_TOKEN || ''}` },
                        body: JSON.stringify({
                            bookingId: booking.id,
                            includeIVA: true,
                            extensionAmount: topupAmountEur,
                            idempotencyKey: `nexi:${transaction.order_id}`,
                        })
                    });
                    console.log(`[nexi-payment-callback] Topup fattura generated — €${topupAmountEur.toFixed(2)}`);
                } catch (invErr) {
                    console.error('[nexi-payment-callback] Topup fattura failed:', invErr);
                }

                // Regenerate the contract so it reflects the modified booking.
                // 2026-08-02: RICONDUZIONE anche sul topup (saldo di una MODIFICA).
                // Come per l'estensione: se la prenotazione era gia' firmata il
                // contratto viene ricondotto (firma originale ristampata sulle nuove
                // condizioni, inviato via WhatsApp gia' firmato) e NON si chiede una
                // nuova firma. Il link di firma parte solo se non c'era firma.
                // 2026-08-17: il contratto esiste per i NOLEGGI. Lavaggio,
                // meccanica e uscite straordinarie non ne hanno uno: senza
                // questo filtro, il saldo di un lavaggio modificato generava un
                // contratto di noleggio (e un link di firma) per un servizio che
                // non si firma. Necessario da quando anche il Prime Wash manda
                // link di saldo con paymentPurpose 'booking_topup'.
                const stTopup = String(booking.service_type || '').toLowerCase();
                const senzaContratto = ['car_wash', 'mechanical', 'mechanical_service', 'uscita_straordinaria'].includes(stTopup);
                if (senzaContratto) {
                    console.log(`[nexi-payment-callback] Topup su "${stTopup}" — servizio senza contratto, niente da rigenerare`);
                } else try {
                    const contractRes = await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/generate-contract`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.ADMIN_API_TOKEN || ''}` },
                        body: JSON.stringify({ bookingId: booking.id, reconduct: true, motivo: 'modifica' })
                    });
                    if (contractRes.ok) {
                        const cd = await contractRes.json().catch(() => ({} as any));
                        if (cd?.reconducted) {
                            console.log(`[nexi-payment-callback] Topup: contratto ricondotto senza nuova firma (booking ${booking.id}) — restamp=${cd?.signed}`);
                        } else {
                            console.log('[nexi-payment-callback] Contract regenerated after topup (nessuna firma precedente)');
                            // Fire signature-init so the customer gets a fresh signing link
                            // on the updated contract.
                            const { data: contractRow } = await supabase
                                .from('contracts')
                                .select('id')
                                .eq('booking_id', booking.id)
                                .order('created_at', { ascending: false })
                                .limit(1)
                                .maybeSingle();
                            if (contractRow?.id) {
                                await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/signature-init`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ contractId: contractRow.id, bookingId: booking.id })
                                });
                                console.log('[nexi-payment-callback] Signature-init fired for updated contract');
                            }
                        }
                    }
                } catch (ctrErr) {
                    console.error('[nexi-payment-callback] Contract regen/send failed:', ctrErr);
                }

                // Customer WhatsApps:
                //   1. Payment received (extension-style receipt).
                //   2. If the topup made the booking FULLY PAID → conferma
                //      noleggio (rental_new_customer). Previously only the
                //      receipt was sent — the admin had asked for the
                //      conferma to arrive only AFTER payment, which is now
                //      honoured here at the moment the balance is cleared.
                const custPhone = booking.customer_phone || booking.booking_details?.customer?.phone;
                if (custPhone) {
                    const custName = booking.customer_name || 'Cliente';
                    const amountEur = topupAmountEur.toFixed(2);
                    const customerMsg = await renderTemplate('payment_received_extension', { custName, amountEur });
                    if (customerMsg) {
                        await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/send-whatsapp-notification`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ customPhone: custPhone, customMessage: customerMsg })
                        });
                    }

                    // Final conferma noleggio — only when payment makes the
                    // booking fully paid.
                    if (fullyPaid) {
                        // Re-fetch the booking to get the fresh status we just
                        // wrote, then pass it to send-whatsapp-notification so
                        // the legacy booking branch picks rental_new_customer.
                        const { data: fullBooking } = await supabase
                            .from('bookings')
                            .select('*')
                            .eq('id', booking.id)
                            .single();
                        if (fullBooking) {
                            await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/send-whatsapp-notification`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    customPhone: custPhone,
                                    booking: {
                                        ...fullBooking,
                                        // 2026-08-18: era 'car_rental' fisso. Da quando
                                        // anche il Prime Wash manda link di saldo, un
                                        // lavaggio saldato faceva partire al cliente la
                                        // conferma di NOLEGGIO. Si usa il service_type
                                        // reale, cosi' ogni servizio prende il suo
                                        // template ('car_rental' solo come ripiego).
                                        service_type: fullBooking.service_type || 'car_rental',
                                        payment_status: 'paid',
                                        isEdit: false,
                                    }
                                })
                            });
                            console.log('[nexi-payment-callback] Topup → fully paid → conferma noleggio sent');
                        }
                    }
                }

                return { statusCode: 200, headers, body: JSON.stringify({ success: true, status: 'topup_paid', fullyPaid }) };
            }
        }

        // ── REGULAR BOOKING PAYMENT ───────────────────────────────────────
        if (isSuccess && transaction.booking_id) {
            const { data: booking } = await supabase
                .from('bookings')
                .select('id, user_id, customer_name, customer_phone, customer_email, vehicle_name, vehicle_plate, vehicle_type, service_type, service_name, appointment_date, payment_method, booking_details, price_total, pickup_date, dropoff_date, pickup_location, dropoff_location, deposit_amount, km_overage_fee, status, payment_status')
                .eq('id', transaction.booking_id)
                .single();

            if (booking) {
                const amountEur = (transaction.amount_cents / 100).toFixed(2);
                const paidAt = new Date().toISOString();

                // RACE CONDITION GUARD: Only confirm if booking is still in a payable state
                // If the expiration job already ran, booking.status might be 'expired'
                // In that case, we still confirm — payment was authorized before expiry
                // (Nexi authorized the charge, so the customer DID pay)
                const wasExpired = booking.status === 'expired';
                if (wasExpired) {
                    console.log(`[nexi-payment-callback] Booking ${booking.id} was expired but payment came through — re-confirming (payment wins over expiry)`);
                }

                // Skip if already paid (duplicate webhook)
                if (booking.booking_details?.nexi_paid_at || booking.payment_status === 'paid' || booking.payment_status === 'succeeded' || booking.payment_status === 'completed') {
                    console.log(`[nexi-payment-callback] Booking ${booking.id} already paid — skipping duplicate confirmation`);
                    return { statusCode: 200, headers, body: JSON.stringify({ success: true, already_paid: true }) };
                }

                // Validate payment amount matches booking price (tolerance: 1 cent for rounding)
                if (booking.price_total && Math.abs(transaction.amount_cents - booking.price_total) > 1) {
                    console.error(`[nexi-payment-callback] AMOUNT MISMATCH: paid ${transaction.amount_cents} cents but booking expects ${booking.price_total} cents — booking ${booking.id}`);
                }

                // ── PREPAID CARD CHECK ─────────────────────────────────
                // Detect prepaid from callback data (paymentInstrumentInfo is in the callback)
                // If prepaid: flag booking for 20% surcharge
                let isPrepaidCard = false
                const guardMaskedPan = callbackData.paymentInstrumentInfo || ''

                try {
                    // 1. BIN lookup from maskedPan in callback data (most reliable)
                    if (guardMaskedPan) {
                        const binMatch = guardMaskedPan.match(/^(\d{6,8})/)
                        if (binMatch) {
                            const binRes = await fetch(`https://lookup.binlist.net/${binMatch[1]}`, {
                                headers: { 'Accept-Version': '3' },
                            })
                            if (binRes.ok) {
                                const binData = await binRes.json()
                                console.log(`[nexi-payment-callback] PREPAID CHECK BIN: type=${binData.type}, prepaid=${binData.prepaid}`)
                                if (binData.type === 'prepaid' || binData.prepaid === true) isPrepaidCard = true
                            }
                        }
                    }

                    // 2. Keyword fallback in callback data
                    if (!isPrepaidCard) {
                        const raw = JSON.stringify(callbackData).toLowerCase()
                        if (raw.includes('prepagat') || raw.includes('"prepaid":true')) isPrepaidCard = true
                    }
                } catch (e) {
                    console.warn('[nexi-payment-callback] Prepaid check error:', e)
                }

                console.log(`[nexi-payment-callback] PREPAID CHECK: isPrepaid=${isPrepaidCard}, maskedPan=${guardMaskedPan}`)

                // Prepaid info logged — no surcharge, popup warning handled on frontend
                // ── END PREPAID CHECK ─────────────────────────────────────

                // Confirm the booking — CONDITIONAL UPDATE for safety
                const { data: confirmedRows } = await supabase.from('bookings').update({
                    payment_status: 'paid',
                    status: 'confirmed',
                    amount_paid: transaction.amount_cents,
                    updated_at: paidAt,
                    booking_details: {
                        ...booking.booking_details,
                        nexi_transaction_id: transactionId || operationId,
                        nexi_contract_id: contractId,
                        nexi_paid_at: paidAt,
                        paymentStatus: 'paid',
                        // 01/10/2026: pagato dopo la scadenza del link (accettato).
                        ...(esitoTardivo.tipo === 'accetta_tardivo' ? {
                            pagamento_tardivo: true,
                            pagamento_tardivo_order_id: orderId,
                            pagamento_tardivo_nota: esitoTardivo.nota,
                        } : {}),
                    }
                })
                .eq('id', booking.id)
                .neq('payment_status', 'paid')  // Guard: don't re-confirm
                .select('id');

                if (!confirmedRows || confirmedRows.length === 0) {
                    console.log(`[nexi-payment-callback] Booking ${booking.id} — conditional update matched 0 rows (already paid by another webhook)`);
                    return { statusCode: 200, headers, body: JSON.stringify({ success: true, already_paid: true }) };
                }

                // 01/10/2026: prenotazione pagata = gli altri link "booking"
                // ancora in attesa non servono piu'.
                await sostituisciLinkInAttesa(supabase, {
                    bookingId: booking.id, scopi: ['booking'], escludiId: transaction.id,
                    sostituitoDa: orderId, motivo: 'prenotazione pagata via Nexi',
                });

                console.log(`[nexi-payment-callback] Booking ${booking.id} confirmed — €${amountEur} paid${wasExpired ? ' (recovered from expired)' : ''}`);


                // Store contractId + card details on customer
                {
                    const custId = booking.booking_details?.customer?.customerId || booking.booking_details?.customer?.id || booking.booking_details?.customer_id;
                    const custEmail = (booking.customer_email || booking.booking_details?.customer?.email || transaction.customer_email || '').toLowerCase().trim();

                    // Fetch card details from Nexi. The shared fetcher retries
                    // /operations/{id} with backoff and falls back to
                    // /orders/{orderId}/operations — without that we lose the
                    // masked PAN whenever Nexi's operation endpoint hasn't yet
                    // populated paymentMethod (eventual consistency observed
                    // on multiple pay-by-link transactions, e.g. Alessio
                    // Manzali's MC where the row ended up with contract_id
                    // but no PAN).
                    let cardInfo: Record<string, any> = {}
                    const card = await fetchNexiCardInfo(NEXI_API_KEY, {
                        operationId,
                        orderId: transaction.order_id,
                    });
                    if (card) {
                        // BIN lookup for credit/debit/prepaid detection.
                        // 2026-06-04: usa `card.bin` esposto da pickCardFields
                        // (cerca anche in paymentMethod.bin, additionalData.bin,
                        // ecc.). Fallback alle prime 6 cifre solo se il bin
                        // esplicito manca — copre i PAN tipo `412345******1234`.
                        // Senza, le carte mascherate `**** **** **** 1234`
                        // restavano "Sconosciuto" in admin.
                        let binType = '';
                        let binBrand = '';
                        const binForLookup = card.bin
                            || (card.maskedPan && /^\d{6}/.test(card.maskedPan.trim()) ? card.maskedPan.trim().substring(0, 6) : '');
                        if (binForLookup && binForLookup.length >= 4) {
                            const binResult = await lookupBin(binForLookup);
                            if (binResult) {
                                binType = binResult.type; // credit, debit, prepaid
                                binBrand = binResult.brand;
                            }
                        }
                        cardInfo = {
                            nexi_card_masked_pan: card.maskedPan,
                            nexi_card_circuit: card.circuit || paymentCircuit || '',
                            nexi_card_type: card.cardType || binType, // credit/debit/prepaid
                            nexi_card_brand: binBrand || card.circuit || paymentCircuit || '',
                            nexi_card_bin: binForLookup || '',
                            nexi_card_updated: new Date().toISOString(),
                        }
                        console.log(`[nexi-payment-callback] Card info: circuit=${cardInfo.nexi_card_circuit} pan=${card.maskedPan} type=${cardInfo.nexi_card_type} bin=${binForLookup} (nexi=${card.cardType || '∅'}, binlookup=${binType || '∅'})`);
                    } else {
                        console.warn(`[nexi-payment-callback] No card info recoverable for op=${operationId} order=${transaction.order_id} — wallet payment or Nexi never exposed PAN`);
                    }

                    const metadataUpdate = {
                        ...(contractId ? { nexi_contract_id: contractId } : {}),
                        nexi_contract_updated: new Date().toISOString(),
                        ...cardInfo,
                        // 09/10/2026: link senza tokenizzazione = nessun token su
                        // Nexi; la carta resta visibile ma non e' addebitabile.
                        ...(transaction.metadata?.tokenization_requested === false ? { nexi_card_non_addebitabile: true } : {}),
                    }

                    // 11/12/2026: pagamento a rate senza carta = questa carta
                    // (tokenizzata dal link) diventa la carta delle rate.
                    if (contractId && transaction.metadata?.tokenization_requested !== false) {
                        await collegaCartaAlleRate(supabase, booking.id, contractId,
                            [cardInfo.nexi_card_masked_pan, cardInfo.nexi_card_circuit].filter(Boolean).join(' · ') || undefined)
                            .catch((e: unknown) => console.warn('[nexi-payment-callback] carta non collegata alle rate:', e));
                    }

                    // Also stamp the card info on the nexi_transactions row
                    // itself so the admin's tokenized-cards UI can recover the
                    // masked PAN / circuit even when customer matching below
                    // misses (e.g. customer not yet in customers_extended,
                    // booking later cancelled). Best-effort — already-set
                    // fields are merged on top.
                    if (Object.keys(cardInfo).length > 0) {
                        await supabase.from('nexi_transactions').update({
                            metadata: { ...(transaction.metadata || {}), ...cardInfo },
                            updated_at: new Date().toISOString(),
                        }).eq('id', transaction.id)
                    }

                    // Customer matching priority: customerId → phone → email.
                    // Phone is the primary identifier in this dataset (many
                    // bookings save the phone reliably even when the email is
                    // missing or has casing/whitespace mismatches between the
                    // booking row and customers_extended).
                    let savedOnCustomer = false;

                    if (custId) {
                        const { data: cust } = await supabase.from('customers_extended').select('id, metadata').eq('id', custId).maybeSingle();
                        if (cust) {
                            await supabase.from('customers_extended').update({
                                metadata: applyTokenizedCardUpdate(cust.metadata, metadataUpdate),
                                updated_at: new Date().toISOString()
                            }).eq('id', cust.id);
                            savedOnCustomer = true;
                            console.log(`[nexi-payment-callback] Saved card info + contractId on customer ${cust.id} (by ID)`);
                        }
                    }

                    // Fallback 1: lookup by phone — primary key in this dataset.
                    // Two-pass: ilike against the raw last-10 digits first (cheap,
                    // catches phones stored as "3923227870", "+393923227870",
                    // "393923227870"). If that misses (formatted phones like
                    // "+39 392 322 7870" or "392.322.7870"), fall back to
                    // fetching a slice of customers_extended and JS-comparing
                    // digit-normalized telefono fields.
                    const custPhoneRaw = booking.customer_phone || booking.booking_details?.customer?.phone || '';
                    const custPhoneDigits = String(custPhoneRaw).replace(/[^0-9]/g, '');
                    if (!savedOnCustomer && custPhoneDigits.length >= 10) {
                        const last10 = custPhoneDigits.slice(-10);
                        let custByPhone: { id: string; metadata: Record<string, unknown> | null } | null = null;

                        const ilikeRes = await supabase
                            .from('customers_extended')
                            .select('id, metadata, telefono')
                            .ilike('telefono', `%${last10}%`)
                            .limit(1)
                            .maybeSingle();
                        if (ilikeRes.data) {
                            custByPhone = ilikeRes.data;
                        } else {
                            // JS fallback for formatted phones the ilike can't match.
                            const { data: candidates } = await supabase
                                .from('customers_extended')
                                .select('id, metadata, telefono')
                                .not('telefono', 'is', null)
                                .order('updated_at', { ascending: false })
                                .limit(5000);
                            const hit = (candidates || []).find(row => {
                                const stored = String(row.telefono || '').replace(/[^0-9]/g, '');
                                return stored.endsWith(last10) || last10.endsWith(stored.slice(-10));
                            });
                            if (hit) custByPhone = { id: hit.id, metadata: hit.metadata };
                        }

                        if (custByPhone) {
                            await supabase.from('customers_extended').update({
                                metadata: applyTokenizedCardUpdate(custByPhone.metadata, metadataUpdate),
                                updated_at: new Date().toISOString()
                            }).eq('id', custByPhone.id);
                            savedOnCustomer = true;
                            console.log(`[nexi-payment-callback] Saved card info + contractId on customer ${custByPhone.id} (by phone: ${last10})`);
                        }
                    }

                    // Fallback 2: lookup by email (case-insensitive)
                    if (!savedOnCustomer && custEmail) {
                        // limit(1) invece di maybeSingle(): con due schede sulla
                        // stessa email maybeSingle() restituisce errore e la carta
                        // restava solo nel tab Nexi.
                        const { data: emailRows } = await supabase
                            .from('customers_extended')
                            .select('id, metadata')
                            .ilike('email', custEmail)
                            .order('updated_at', { ascending: false })
                            .limit(1);
                        const custByEmail = emailRows?.[0];
                        if (custByEmail) {
                            await supabase.from('customers_extended').update({
                                metadata: applyTokenizedCardUpdate(custByEmail.metadata, metadataUpdate),
                                updated_at: new Date().toISOString()
                            }).eq('id', custByEmail.id);
                            savedOnCustomer = true;
                            console.log(`[nexi-payment-callback] Saved card info + contractId on customer ${custByEmail.id} (by email: ${custEmail})`);
                        }
                    }

                    if (!savedOnCustomer) {
                        console.warn(`[nexi-payment-callback] Could not find customer to save card info. custId=${custId}, email=${custEmail}, phoneDigits=${custPhoneDigits}`);
                    }
                }

                // Send booking confirmation to customer via WhatsApp — uses Messaggi di Sistema templates
                const custPhone = booking.customer_phone || booking.booking_details?.customer?.phone;
                const baseUrl = process.env.URL || 'https://platform.dr7ai.com';
                if (custPhone) {
                    // Mark payment as received so templates render "Pagato" via payment_status
                    const bookingForMsg = { ...booking, payment_status: 'succeeded', payment_method: booking.payment_method || 'Nexi Pay by Link' };
                    await fetch(`${baseUrl}/.netlify/functions/send-whatsapp-notification`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ customPhone: custPhone, booking: bookingForMsg })
                    });
                    console.log('[nexi-payment-callback] Customer confirmation dispatched (template-based)');
                }

                // Messaggi di Sistema Pro — fire instant template per on_payment.
                // Tutti i template "Al pagamento ricevuto" con offset basso (<= 1h)
                // partono qui in real-time. Quelli con offset alto restano al cron.
                try {
                    const { triggerSystemMessageEvent } = await import('./utils/triggerSystemMessageEvent');
                    const r = await triggerSystemMessageEvent({ bookingId: booking.id, event: 'on_payment' });
                    if (r.sent || r.errors) {
                        console.log(`[nexi-payment-callback] system messages on_payment: sent=${r.sent} skipped=${r.skipped} errors=${r.errors}`);
                    }
                } catch (e: any) {
                    console.error('[nexi-payment-callback] system messages on_payment trigger failed:', e.message);
                }

                // Admin notification — uses nexi_payment_received_admin template
                await fetch(`${baseUrl}/.netlify/functions/send-whatsapp-notification`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        // 01/10/2026: senza notifyAdmin send-whatsapp-notification non
                        // ha destinatario e salta l'invio in silenzio: l'avviso
                        // "pagamento ricevuto" alla direzione non partiva mai.
                        notifyAdmin: true,
                        templateKey: 'nexi_payment_received_admin',
                        templateVars: {
                            '{customer_name}': booking.customer_name || 'N/A',
                            '{amount}': amountEur,
                            '{booking_id}': `DR7-${booking.id.substring(0, 8).toUpperCase()}`,
                            '{vehicle_name}': booking.vehicle_name || 'N/A',
                        },
                    }),
                });

                // Auto-generate contract → then send signing link via WhatsApp
                // Skip for car wash / mechanical bookings — only car rentals get contracts
                const isWashOrMech = booking.service_type === 'car_wash' || booking.service_type === 'mechanical_service' || booking.service_type === 'mechanical' || booking.vehicle_type === 'car_wash' || booking.vehicle_type === 'mechanical' || booking.booking_details?.type === 'car_wash' || booking.booking_details?.type === 'mechanical' || booking.booking_details?.service_type === 'car_wash'
                if (isWashOrMech) {
                    console.log(`[nexi-payment-callback] Skipping contract for non-car booking (type: ${booking.vehicle_type || booking.booking_details?.type})`);

                    // DR7 Privilege per LAVAGGIO — invia codice sconto subito
                    // dopo la conferma del pagamento. Solo per car_wash (non
                    // mechanical). Idempotente via dr7_privilege_sent_at.
                    const isCarWash = booking.service_type === 'car_wash' || booking.booking_details?.type === 'car_wash' || booking.booking_details?.service_type === 'car_wash'
                    if (isCarWash) {
                        try {
                            const { sendDr7Privilege } = await import('./utils/dr7Privilege')
                            const result = await sendDr7Privilege(supabase, booking as any, 'lavaggio')
                            if (result.sent) {
                                console.log(`[nexi-payment-callback] ✅ DR7 Privilege lavaggio sent: ${result.code}`)
                            } else if (result.skipped) {
                                console.log(`[nexi-payment-callback] DR7 Privilege lavaggio skipped: ${result.skipped}`)
                            } else if (result.error) {
                                console.warn(`[nexi-payment-callback] DR7 Privilege lavaggio failed: ${result.error}`)
                            }
                        } catch (privErr: any) {
                            console.error('[nexi-payment-callback] ⚠️ DR7 Privilege lavaggio error:', privErr.message)
                        }
                    }
                } else {
                    // DR7 Privilege per NOLEGGIO — invia codice subito al
                    // pagamento (in passato partiva solo dopo la firma del
                    // contratto). Idempotente via dr7_privilege_sent_at:
                    // se signature-complete prova a re-inviare, viene
                    // skippato grazie al flag.
                    try {
                        const { sendDr7Privilege } = await import('./utils/dr7Privilege')
                        const result = await sendDr7Privilege(supabase, booking as any, 'noleggio')
                        if (result.sent) {
                            console.log(`[nexi-payment-callback] ✅ DR7 Privilege noleggio sent: ${result.code}`)
                        } else if (result.skipped) {
                            console.log(`[nexi-payment-callback] DR7 Privilege noleggio skipped: ${result.skipped}`)
                        } else if (result.error) {
                            console.warn(`[nexi-payment-callback] DR7 Privilege noleggio failed: ${result.error}`)
                        }
                    } catch (privErr: any) {
                        console.error('[nexi-payment-callback] ⚠️ DR7 Privilege noleggio error:', privErr.message)
                    }

                    try {
                    const baseUrl = process.env.URL || 'https://platform.dr7ai.com';
                    // Tour Noleggio Aria/Mare/Soggiorni: NESSUN contratto da firmare.
                    // 02/12/2026: anche i tour Terra con autista (car_rental con
                    // tour_departure_id): il cliente e' passeggero, non firma.
                    const isTourBooking = isPrenotazioneTour(booking);
                    // 26/09/2026 (direzione): se il cliente ha gia' un link di
                    // firma valido (prenotazione Confermata da saldare: il link
                    // parte alla conferma) o ha gia' firmato, il pagamento NON
                    // rigenera il contratto e NON manda un altro link. Prima
                    // ripartiva sempre, e su un contratto firmato la
                    // rigenerazione annullava pure la firma. Stessa regola di
                    // src/utils/linkFirmaGiaInviato.ts (Segna Pagato).
                    const { data: contrattoFirmato } = await supabase
                        .from('contracts')
                        .select('signed_pdf_url')
                        .eq('booking_id', booking.id)
                        .order('created_at', { ascending: false })
                        .limit(1)
                        .maybeSingle();
                    const { data: linkValidi } = await supabase
                        .from('signature_requests')
                        .select('id')
                        .eq('booking_id', booking.id)
                        .in('status', ['pending', 'otp_sent', 'otp_verified', 'signed'])
                        .limit(1);
                    const linkGiaInviato = !!contrattoFirmato?.signed_pdf_url || (linkValidi || []).length > 0;
                    if (isTourBooking) {
                        console.log('[nexi-payment-callback] Tour (Aria/Mare/Soggiorni o Terra con autista) — nessun contratto da firmare');
                    } else if (linkGiaInviato) {
                        console.log(`[nexi-payment-callback] Link firma gia' inviato o contratto firmato (booking ${booking.id}) — niente nuovo contratto ne' link`);
                    } else {
                    const contractRes = await fetch(`${baseUrl}/.netlify/functions/generate-contract`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ bookingId: booking.id })
                    });
                    const contractData = await contractRes.json();

                    if (contractRes.ok && contractData.success) {
                        console.log('[nexi-payment-callback] Contract PDF generated:', contractData.url);

                        // Fetch the contract record from DB to get its ID for signature-init
                        const { data: contractRow } = await supabase
                            .from('contracts')
                            .select('id')
                            .eq('booking_id', booking.id)
                            // 01/10/2026: maybeSingle, niente 406 se il contratto non c'e'
                            .maybeSingle();

                        if (contractRow) {
                            // Send signing link to customer via WhatsApp
                            const sigRes = await fetch(`${baseUrl}/.netlify/functions/signature-init`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ contractId: contractRow.id, bookingId: booking.id })
                            });
                            const sigData = await sigRes.json();

                            if (sigRes.ok) {
                                console.log('[nexi-payment-callback] Signing link sent to customer');
                            } else {
                                console.error('[nexi-payment-callback] Signature init failed:', sigData.error);
                            }
                        } else {
                            console.error('[nexi-payment-callback] Contract record not found in DB for booking:', booking.id);
                        }
                    } else {
                        console.error('[nexi-payment-callback] Contract generation failed:', contractData.error || contractData);
                    }
                    }
                    } catch (contractErr) {
                        console.error('[nexi-payment-callback] Contract/signing error:', contractErr);
                    }
                }

                // Auto-generate fattura for paid booking
                try {
                    const adminToken = process.env.ADMIN_API_TOKEN || '';
                    const invRes = await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/generate-invoice-from-booking`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${adminToken}`,
                        },
                        body: JSON.stringify({ bookingId: booking.id, includeIVA: true })
                    });
                    if (invRes.ok) {
                        console.log('[nexi-payment-callback] ✅ Fattura generated for booking:', booking.id);
                    } else {
                        const errData = await invRes.json().catch(() => ({}));
                        console.error('[nexi-payment-callback] ❌ Fattura failed:', invRes.status, errData.error || errData.message);
                    }
                } catch (invErr) {
                    console.error('[nexi-payment-callback] Fattura generation failed:', invErr);
                }

                // ── GLOBAL PREPAID CARD GUARD + CARD BONUS ──────────────────
                const isInitialBooking = paymentPurpose === 'booking'
                const isEligibleService = !booking.service_type || booking.service_type === 'car_rental' || booking.service_type === 'car_wash'
                const paidCents = transaction.amount_cents

                if (paidCents > 0) try {
                    // Detect card type using shared guard (Nexi API + BIN + keywords)
                    const opId = operationId || transactionId
                    const cardCheck = await detectCardType(opId || '', callbackData)

                    const custId = booking.booking_details?.customer?.customerId || booking.booking_details?.customer?.id || booking.booking_details?.customer_id || booking.user_id
                    const custPhone = booking.customer_phone || booking.booking_details?.customer?.phone

                    // Log every card check attempt
                    await logCardAttempt({
                        bookingId: booking.id,
                        customerId: custId,
                        customerName: booking.customer_name,
                        customerEmail: booking.customer_email,
                        cardCheck,
                        operationType: paymentPurpose,
                        nexiOrderId: orderId,
                        nexiOperationId: opId
                    })

                    console.log(`[nexi-payment-callback] Card guard: type=${cardCheck.cardType}, prepaid=${cardCheck.isPrepaid}, method=${cardCheck.detectionMethod}, circuit=${cardCheck.cardCircuit}`)

                    const isPrepagata = cardCheck.isPrepaid
                    const isCredito = cardCheck.cardType === 'credit'
                    const isDebito = cardCheck.cardType === 'debit'

                if (isPrepagata) {
                    // PREPAGATA: void payment + mark as failed
                    console.log(`[nexi-payment-callback] PREPAGATA — voiding payment, refusing booking ${booking.id}`)

                    // Void the payment immediately
                    const refundOpId = operationId || transactionId
                    if (refundOpId) await voidNexiTransaction(refundOpId)

                    await supabase.from('bookings').update({
                        payment_status: 'failed',
                        booking_details: {
                            ...(booking.booking_details || {}),
                            prepaid_card_rejected: true,
                            prepaid_rejected_at: new Date().toISOString()
                        }
                    }).eq('id', booking.id)

                    // Don't continue with bonus — payment refused
                } else if (isCredito || isDebito) {
                    // DR7 CLUB TIER CASHBACK: Access 2% / Black 3% / Signature 4%
                    // Applies to ALL card payments (booking, extension, topup, danni, etc.)
                    // Only granted to active DR7 Club members. Non-Club: no cashback.
                    // Stored in user_credit_balance with reference_type='card_bonus'
                    // so daily interest accrual excludes it from principal.
                    let userId = booking.user_id;
                    if (!userId) {
                        const custEmail = (booking.customer_email || booking.booking_details?.customer?.email || '').toLowerCase().trim();
                        if (custEmail) {
                            const { data: authUsers } = await supabase.auth.admin.listUsers();
                            const matchedUser = authUsers?.users?.find((u: any) =>
                                u.email?.toLowerCase().trim() === custEmail
                            );
                            if (matchedUser) {
                                userId = matchedUser.id;
                                console.log(`[nexi-payment-callback] Found auth user by email: ${custEmail} → ${userId}`);
                            }
                        }
                    }

                    const cashbackPct = userId ? await getClubCashbackPct(supabase, userId) : null;

                    if (cashbackPct == null) {
                        console.log(`[nexi-payment-callback] No active DR7 Club for user ${userId || '(unknown)'} — skipping cashback`);
                    } else try {
                        const percentage = cashbackPct / 100;
                        const bonusCents = Math.round(paidCents * percentage);
                        const bonusEur = (bonusCents / 100).toFixed(2);
                        const percentLabel = `${cashbackPct}%`;
                        const cardLabel = isCredito ? 'carta di credito' : 'carta di debito';

                        console.log(`[nexi-payment-callback] DR7 Club cashback ${percentLabel} (${cardLabel}): €${bonusEur} of €${amountEur} for ${paymentPurpose}`);

                        if (userId) {
                            // Get or create credit balance
                            let { data: creditBalance } = await supabase
                                .from('user_credit_balance')
                                .select('user_id, balance')
                                .eq('user_id', userId)
                                .maybeSingle();

                            const currentBalance = creditBalance?.balance ? parseFloat(creditBalance.balance) : 0;
                            const bonusEurNum = bonusCents / 100;
                            const newBalance = Math.round((currentBalance + bonusEurNum) * 100) / 100;

                            if (!creditBalance) {
                                // Create credit balance row
                                await supabase.from('user_credit_balance').insert({
                                    user_id: userId,
                                    balance: newBalance,
                                    last_updated: new Date().toISOString()
                                });
                            } else {
                                // Update existing balance
                                await supabase.from('user_credit_balance').update({
                                    balance: newBalance,
                                    last_updated: new Date().toISOString()
                                }).eq('user_id', userId);
                            }

                            // Record transaction
                            await supabase.from('credit_transactions').insert({
                                user_id: userId,
                                transaction_type: 'credit',
                                amount: bonusEurNum,
                                balance_after: newBalance,
                                description: `Bonus ${percentLabel} pagamento ${cardLabel} - Prenotazione #${booking.id.substring(0, 8).toUpperCase()}`,
                                reference_id: booking.id,
                                reference_type: 'card_bonus'
                            });

                            console.log(`[nexi-payment-callback] Credit wallet bonus: €${bonusEur} added for ${cardLabel}. New balance: €${newBalance.toFixed(2)}`);

                            // Notify customer about bonus
                            if (custPhone) {
                                const custName = booking.customer_name || 'Cliente';
                                const customerMsg = await renderTemplate('wallet_bonus_credit', { custName, bonusEur, cardLabel, percentLabel, newBalance: newBalance.toFixed(2) });
                                if (customerMsg === null) {
                                    console.log('[nexi-payment-callback] Template "wallet_bonus_credit" missing/disabled — skipping send');
                                } else {
                                    await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/send-whatsapp-notification`, {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({
                                            customPhone: custPhone,
                                            customMessage: customerMsg
                                        })
                                    });
                                }
                            }

                            // Notify admin
                            const NOTIFICATION_PHONE = await getAdminNotificationPhone();
                            if (GREEN_API_INSTANCE_ID && GREEN_API_TOKEN && !(await whatsappFermo())) {
                                const adminBonusMsg = await renderTemplate('wallet_bonus_credit_admin', { customer_name: booking.customer_name || '-', cardLabel, bonusEur, percentLabel, newBalance: newBalance.toFixed(2), bookingRef: booking.id.substring(0, 8).toUpperCase() });
                                if (adminBonusMsg === null) {
                                    console.log('[nexi-payment-callback] Template "wallet_bonus_credit_admin" missing/disabled — skipping send');
                                } else {
                                    await fetch(`https://api.greenapi.com/waInstance${GREEN_API_INSTANCE_ID}/sendMessage/${GREEN_API_TOKEN}`, {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({
                                            chatId: `${NOTIFICATION_PHONE}@c.us`,
                                            message: adminBonusMsg
                                        })
                                    });
                                }
                            }
                        } else {
                            console.warn(`[nexi-payment-callback] No auth user found for card bonus. Customer: ${booking.customer_name}, email: ${booking.customer_email}. Bonus of €${bonusEur} NOT applied.`);
                        }
                    } catch (walletErr) {
                        console.error('[nexi-payment-callback] Credit wallet bonus error:', walletErr);
                    }
                }
                } catch (bonusErr) {
                    console.error('[nexi-payment-callback] Card bonus processing error (non-fatal):', bonusErr);
                }
            }
        }

        // ── PAGAMENTO SU CLIENTE, SENZA PRENOTAZIONE ──────────────────────
        // 28/08/2026: link di pagamento creato dal tab Clienti (incasso al
        // volo, prenotazione non ancora esistente). Tutta la registrazione
        // della carta vive dentro il ramo "REGULAR BOOKING PAYMENT": senza
        // booking_id il cliente pagava ma la carta non finiva sulla sua
        // scheda, cioe' proprio il motivo per cui il link e' stato creato.
        if (isSuccess && !transaction.booking_id) {
            try {
                const meta = transaction.metadata || {};
                const custIdLink = meta.customer_id || null;
                const custEmailLink = (transaction.customer_email || meta.customer_email || '').toLowerCase().trim();

                let cardInfoLink: Record<string, any> = {};
                const cardLink = await fetchNexiCardInfo(NEXI_API_KEY, {
                    operationId,
                    orderId: transaction.order_id,
                });
                if (cardLink) {
                    let binType = '';
                    let binBrand = '';
                    const binForLookup = cardLink.bin
                        || (cardLink.maskedPan && /^\d{6}/.test(cardLink.maskedPan.trim()) ? cardLink.maskedPan.trim().substring(0, 6) : '');
                    if (binForLookup && binForLookup.length >= 4) {
                        const binResult = await lookupBin(binForLookup);
                        if (binResult) { binType = binResult.type; binBrand = binResult.brand; }
                    }
                    cardInfoLink = {
                        nexi_card_masked_pan: cardLink.maskedPan,
                        nexi_card_circuit: cardLink.circuit || paymentCircuit || '',
                        nexi_card_type: cardLink.cardType || binType,
                        nexi_card_brand: binBrand || cardLink.circuit || paymentCircuit || '',
                        nexi_card_bin: binForLookup || '',
                        nexi_card_updated: new Date().toISOString(),
                    };
                    // La carta resta anche sulla riga della transazione: il tab
                    // Nexi deve mostrarla pure se il cliente non si aggancia.
                    await supabase.from('nexi_transactions').update({
                        metadata: { ...meta, ...cardInfoLink },
                        updated_at: new Date().toISOString(),
                    }).eq('id', transaction.id);
                }

                const aggiornamento = {
                    ...(contractId ? { nexi_contract_id: contractId } : {}),
                    nexi_contract_updated: new Date().toISOString(),
                    ...cardInfoLink,
                };

                let cliente: any = null;
                if (custIdLink) {
                    const { data } = await supabase.from('customers_extended').select('id, metadata').eq('id', custIdLink).maybeSingle();
                    cliente = data;
                }
                if (!cliente && custEmailLink) {
                    const { data } = await supabase.from('customers_extended').select('id, metadata').eq('email', custEmailLink).maybeSingle();
                    cliente = data;
                }

                if (cliente) {
                    await supabase.from('customers_extended').update({
                        metadata: applyTokenizedCardUpdate(cliente.metadata, aggiornamento),
                        updated_at: new Date().toISOString(),
                    }).eq('id', cliente.id);
                    console.log(`[nexi-payment-callback] Link cliente: carta registrata sulla scheda ${cliente.id}`);
                } else {
                    console.warn(`[nexi-payment-callback] Link cliente: nessuna scheda trovata (id=${custIdLink || '-'}, email=${custEmailLink || '-'}) — carta salvata solo sulla transazione`);
                }
            } catch (linkErr) {
                console.error('[nexi-payment-callback] Link cliente: registrazione carta fallita (non bloccante):', linkErr);
            }

            // 19/11/2026: fattura del link cliente. Prima non partiva mai.
            // Dati di fatturazione mancanti = la funzione la mette in attesa e
            // parte al salvataggio della scheda cliente (CustomersTab).
            if ((transaction.metadata?.payment_purpose || '') === 'cliente') {
                try {
                    const invRes = await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/generate-invoice-from-booking`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${process.env.ADMIN_API_TOKEN || ''}`,
                        },
                        body: JSON.stringify({ purchaseType: 'link_cliente', purchaseId: transaction.id }),
                    });
                    const esito = await invRes.json().catch(() => ({}));
                    console.log(`[nexi-payment-callback] Link cliente fattura: HTTP ${invRes.status}`, JSON.stringify(esito).slice(0, 300));
                } catch (invErr) {
                    console.error('[nexi-payment-callback] Link cliente fattura fallita (non bloccante):', invErr);
                }
            }
        }

        return {
            statusCode: 200,
            headers,
            body: JSON.stringify({ success: true, status: isSuccess ? 'confirmed' : 'failed' })
        };

    } catch (error: any) {
        console.error('[nexi-payment-callback] Error:', error);
        return {
            statusCode: 500,
            headers,
            body: JSON.stringify({ error: error.message })
        };
    }
};

export { handler };
