import { getCorsOrigin } from './cors-headers'
import { Handler } from '@netlify/functions';
import { createClient } from '@supabase/supabase-js';
import { nexiCallWithRecurrenceFallback } from './utils/nexiTokenizationFallback';
import { adminBaseUrl, successUrl, cancelUrl } from './utils/paymentReturnUrls';
import { funzioneFerma } from './utils/systemControl'
import { sostituisciLinkInAttesa } from './utils/linkInAttesa'

const supabaseUrl = process.env.VITE_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabase = createClient(supabaseUrl, supabaseServiceKey);

const NEXI_API_KEY = process.env.NEXI_API_KEY!;
const NEXI_BASE_URL = 'https://xpay.nexigroup.com/api/phoenix-0.0/psp/api/v1';

/**
 * PAY-BY-LINK — Payment Link Generation
 *
 * EXPIRATION RULES:
 * - Default for bookings: 1 hour (expirationHours=1)
 * - Configurable via expirationHours or expirationDays
 * - Nexi riceve la sola DATA di scadenza (yyyy-MM-dd), in paymentSession
 * - Rentora stores payment_link_sent_at and payment_link_expires_at (UTC ISO)
 * - The cancel job + callback both validate against payment_link_expires_at
 * - 01/10/2026: su Nexi il link resta pagabile fino al giorno dopo. Il callback
 *   NON scarta piu' i pagamenti tardivi: li registra, oppure (prenotazione
 *   annullata / gia' saldata) apre un allarme staff — utils/pagamentoTardivo.ts
 */

const handler: Handler = async (event) => {
    const headers = {
        'Access-Control-Allow-Origin': getCorsOrigin(event.headers.origin),
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 200, headers, body: '' };
    }

    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, headers, body: 'Method Not Allowed' };
    }

    try {
        const {
            bookingId,
            amount,
            customerEmail,
            customerName,
            description,
            expirationDays = 7,
            expirationHours, // Override: 1 = 1 hour (default for bookings)
            paymentPurpose,
            cauzioneId, // 2026-07-18: link INCASSO cauzione — il callback marca Incassata
            customerId, // 2026-08-28: link creato dal tab Clienti (senza prenotazione):
                        // serve al callback per registrare la carta sulla scheda giusta
            rataId, // 11/12/2026: link di una RATA (paymentPurpose 'rata'): il callback segna quella rata
        } = JSON.parse(event.body || '{}');
        // Interruttore System Control: pagamenti online spenti = nessun nuovo
        // link o checkout Nexi. Callback e addebiti su carta salvata non passano da qui.
        const fermaPagamenti = await funzioneFerma('pagamenti_online')
        if (fermaPagamenti) return { statusCode: 503, headers, body: JSON.stringify({ error: fermaPagamenti, code: 'pagamenti_online_off' }) }

        if (!NEXI_API_KEY) {
            return { statusCode: 500, headers, body: JSON.stringify({ error: 'Configurazione Nexi mancante (API key)' }) };
        }

        if (!amount || amount <= 0) {
            return { statusCode: 400, headers, body: JSON.stringify({ error: 'Valid amount is required' }) };
        }

        // ─── Timestamps ─────────────────────────────────────────────────
        // payment_link_sent_at = NOW (UTC)
        // payment_link_expires_at = NOW + expirationHours (or expirationDays)
        const sentAt = new Date(); // UTC server time = moment of link creation
        const expiresAt = new Date(sentAt.getTime());

        if (expirationHours) {
            expiresAt.setTime(expiresAt.getTime() + expirationHours * 60 * 60 * 1000);
        } else {
            expiresAt.setDate(expiresAt.getDate() + Math.max(expirationDays, 1));
        }

        // ─── Nexi expiration format ─────────────────────────────────────
        // Nexi v2 paybylink accetta la sola data: "yyyy-MM-dd"
        // Must be in Europe/Rome timezone for Nexi's interpretation
        // Nexi date-level expiry: must be at least tomorrow
        // Server-side callback enforces the actual 1-hour expiry
        const romeNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Rome' }));
        const nexiExpiry = new Date(romeNow);
        nexiExpiry.setDate(nexiExpiry.getDate() + 1); // always tomorrow minimum
        const nexiExpirationStr = `${nexiExpiry.getFullYear()}-${String(nexiExpiry.getMonth() + 1).padStart(2, '0')}-${String(nexiExpiry.getDate()).padStart(2, '0')}`;

        console.log('[nexi-pay-by-link] sentAt (UTC):', sentAt.toISOString());
        console.log('[nexi-pay-by-link] expiresAt (UTC):', expiresAt.toISOString());
        console.log('[nexi-pay-by-link] Nexi expiration (Rome):', nexiExpirationStr);
        console.log('[nexi-pay-by-link] Duration:', expirationHours ? `${expirationHours}h` : `${expirationDays}d`);

        // ─── Order ID ───────────────────────────────────────────────────
        const ts = Date.now().toString(36);
        const orderId = bookingId
            ? `P${bookingId.slice(0, 8)}${ts}`.slice(0, 18)
            : `P${ts}${Math.floor(Math.random() * 1000)}`.slice(0, 18);

        const amountCents = Math.round(amount * 100);

        // ─── Nexi Payload ───────────────────────────────────────────────
        const payload = {
            order: {
                orderId,
                amount: amountCents.toString(),
                currency: 'EUR',
                description: description || 'Pagamento DR7',
                customerInfo: {
                    cardHolderEmail: customerEmail || '',
                    cardHolderName: customerName || ''
                }
            },
            paymentSession: {
                actionType: 'PAY',
                captureType: 'IMPLICIT',
                amount: amountCents.toString(),
                language: 'ita',
                expirationDate: nexiExpirationStr,
                resultUrl: successUrl(orderId),
                cancelUrl: cancelUrl(orderId),
                notificationUrl: `${adminBaseUrl()}/.netlify/functions/nexi-payment-callback`,
                // 09/10/2026: tokenizzazione RIMESSA. Il 01/09 era stata tolta
                // pensando che `recurrence` spegnesse il 3D Secure, e
                // supponendo che il gateway tokenizzasse da solo. Falso: dei 69
                // incassi tra il 01/09 e il 09/10 NESSUNO ha un contractId su
                // Nexi (GET /orders/{id}, additionalData.contractId assente),
                // quindi nessuna di quelle carte era addebitabile (danni, sforo).
                // Prova che il blocco non spegne il 3DS: le pre-autorizzazioni
                // cauzione con lo STESSO blocco, dopo il 01/09, sono passate con
                // threeDS = "S" e contratto creato (C03108f05mty85boa 12/09,
                // PAmtiwb4r4wp8x 01/09 sera). Il blocco totale del 01/09 mattina
                // aveva un payload identico al 30/08, quando si incassava.
                // Se i link tornano a fallire con threeDS = "N" su carte diverse,
                // guardare prima i pagamenti cauzione: se passano, il problema e'
                // altrove. Vedi anche il fallback su 400 in creazione.
                recurrence: {
                    action: 'CONTRACT_CREATION',
                    contractId: orderId,
                    contractType: 'MIT_UNSCHEDULED',
                },
            },
            // 25/08/2026 (verificato sul campo, 12 varianti provate contro
            // l'API di produzione): `expirationDate` alla RADICE e' OBBLIGATORIO.
            // Senza, Nexi risponde sempre 400 anche se la data e' dentro
            // paymentSession:
            //   ERROR DURING PARSE FIELD expirationTime VALUE null
            //   - DATE DOES NOT RESPECT ANY SUPPORTED FORMAT: [2026-08-25 ...]
            // Con la data in radice il link parte (status ACTIVE, scadenza
            // riportata a 23:59:59 del giorno indicato). Non toglierla.
            expirationDate: nexiExpirationStr,
        };

        console.log('[nexi-pay-by-link] Payload:', JSON.stringify(payload));

        // ─── Call Nexi API (with tokenization fallback) ─────────────────
        const correlationId = crypto.randomUUID();
        const payByLinkUrl = NEXI_BASE_URL.replace('/v1', '/v2') + '/orders/paybylink';

        const { response, responseText, usedFallback } = await nexiCallWithRecurrenceFallback({
            url: payByLinkUrl,
            apiKey: NEXI_API_KEY,
            correlationId,
            payload,
            logTag: 'nexi-pay-by-link',
        });

        console.log('[nexi-pay-by-link] Response:', response.status, responseText.substring(0, 500), 'fallback:', usedFallback);

        let responseData: any;
        try {
            responseData = JSON.parse(responseText);
        } catch {
            return {
                statusCode: 502, headers,
                body: JSON.stringify({ error: `Nexi API error (${response.status}): ${responseText.substring(0, 200) || 'risposta vuota'}` })
            };
        }

        if (!response.ok) {
            // Il corpo grezzo va nei log: `errors[0].description` da solo
            // nasconde il campo che Nexi ha rifiutato, e senza quello un 400
            // e' impossibile da diagnosticare a posteriori.
            console.error('[nexi-pay-by-link] Nexi error:', response.status, JSON.stringify(responseData), 'correlationId:', correlationId, 'payload:', JSON.stringify(payload));
            return {
                statusCode: response.status, headers,
                body: JSON.stringify({
                    error: responseData.errors?.[0]?.description || 'Failed to create payment link',
                    nexiCode: responseData.errors?.[0]?.code || null,
                    correlationId,
                })
            };
        }

        const paymentUrl = responseData.paymentLink?.link || responseData.hostedPage;
        const nexiLinkId = responseData.paymentLink?.linkId || null;
        console.log('[nexi-pay-by-link] Payment URL:', paymentUrl, 'linkId:', nexiLinkId);

        // ─── Store in nexi_transactions ─────────────────────────────────
        const { error: dbError } = await supabase
            .from('nexi_transactions')
            .insert({
                order_id: orderId,
                booking_id: bookingId || null,
                amount_cents: amountCents,
                status: 'pending',
                payment_link: paymentUrl,
                description: description || 'Pagamento DR7',
                customer_email: customerEmail || null,
                contract_id: orderId.slice(0, 18),
                metadata: {
                    type: 'pay_by_link',
                    payment_purpose: paymentPurpose || 'booking',
                    cauzione_id: cauzioneId || null, // 2026-07-18: usato dal callback per marcare Incassata
                    rata_id: rataId || null, // 11/12/2026: pagamento a rate
                    customer_name: customerName,
                    customer_id: customerId || null,
                    nexi_link_id: nexiLinkId,
                    tokenization_requested: !usedFallback,
                    tokenization_fallback_used: usedFallback,
                    // ─── EXPIRATION TRACKING (UTC) ───
                    payment_link_sent_at: sentAt.toISOString(),
                    payment_link_expires_at: expiresAt.toISOString(),
                    payment_provider_expires_at: nexiExpirationStr,
                    nexi_response: responseData,
                },
                created_at: sentAt.toISOString()
            });

        if (dbError) console.error('[nexi-pay-by-link] DB error:', dbError);

        // 01/10/2026: nuovo link = i link precedenti della STESSA prenotazione
        // e dello STESSO scopo ancora `pending` diventano 'superseded'. Solo se
        // il nuovo e' stato salvato: altrimenti non resterebbe nessun link
        // valido in attesa. Il vecchio resta pagabile su Nexi: se il cliente
        // lo paga, il callback lo controlla (pagamentoTardivo.ts).
        if (bookingId && !dbError) {
            const { data: nuovo } = await supabase
                .from('nexi_transactions')
                .select('id')
                .eq('order_id', orderId)
                .maybeSingle();
            await sostituisciLinkInAttesa(supabase, {
                bookingId,
                scopi: [paymentPurpose || 'booking'],
                escludiId: nuovo?.id || null,
                sostituitoDa: orderId,
                motivo: 'nuovo link generato',
            });
        }

        // Note: the caller (ReservationsTab / PenaltyModal / DanniModal) writes
        // booking_details with the payment link + pending penali/danni entries
        // BEFORE invoking this function. Previously this block did
        // `.update({ booking_details: undefined })` which could wipe the
        // freshly-saved booking_details — removed to prevent penali/danni
        // with nexi_pay_by_link status from vanishing before they reach the
        // "In attesa di pagamento" list.

        // ─── Return with exact expiration timestamps ────────────────────
        return {
            statusCode: 200, headers,
            body: JSON.stringify({
                success: true,
                paymentUrl,
                paymentLink: paymentUrl,
                orderId,
                nexiLinkId,
                amount,
                // Expiration timestamps (UTC ISO)
                sentAt: sentAt.toISOString(),
                expiresAt: expiresAt.toISOString(),
                providerExpiresAt: nexiExpirationStr,
                message: 'Payment link created successfully'
            })
        };

    } catch (error: any) {
        console.error('[nexi-pay-by-link] Error:', error);
        return { statusCode: 500, headers, body: JSON.stringify({ error: error.message }) };
    }
};

export { handler };
