import { getCorsOrigin } from './cors-headers'
import { Handler } from '@netlify/functions';
import { createClient } from '@supabase/supabase-js';
import { requireAuth } from './require-auth'

const supabaseUrl = process.env.VITE_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabase = createClient(supabaseUrl, supabaseServiceKey);

// 2026-08-18 — CAUSA DEL "Nexi ha rifiutato lo sblocco: HTTP 401".
// Questa era l'UNICA function Nexi a partire da NEXI_API_KEY_EXPLICIT: tutte
// le altre (creazione pre-auth, cattura, pay-by-link) usano NEXI_API_KEY. Una
// pre-autorizzazione si annulla con la STESSA chiave/terminale che l'ha
// autorizzata: con una chiave diversa Nexi risponde 401 anche su un
// operationId corretto — ed e' esattamente quello che succedeva (401 pure
// sulla lettura delle operazioni, quindi nemmeno la ricerca poteva aiutare).
// Ordine invertito: prima la chiave standard, l'altra solo come ripiego.
const NEXI_API_KEY = process.env.NEXI_API_KEY || process.env.NEXI_API_KEY_EXPLICIT!;
// Diagnostica (nessun segreto esposto: solo QUALE variabile e' in uso e se le
// due differiscono). Serve a distinguere due 401 molto diversi: chiave
// sbagliata, oppure chiave giusta senza diritto di annullamento su quel
// terminale — nel secondo caso il codice non c'entra e va risolto con Nexi.
const NEXI_KEY_SOURCE = process.env.NEXI_API_KEY
    ? 'NEXI_API_KEY'
    : (process.env.NEXI_API_KEY_EXPLICIT ? 'NEXI_API_KEY_EXPLICIT' : 'NESSUNA');
const NEXI_KEY_BOTH_SET = !!process.env.NEXI_API_KEY && !!process.env.NEXI_API_KEY_EXPLICIT;
const NEXI_KEY_DIFFERENT = NEXI_KEY_BOTH_SET && process.env.NEXI_API_KEY !== process.env.NEXI_API_KEY_EXPLICIT;
const NEXI_BASE_URL = 'https://xpay.nexigroup.com/api/phoenix-0.0/psp/api/v1';

const handler: Handler = async (event) => {
    const headers = {
        'Access-Control-Allow-Origin': getCorsOrigin(event.headers.origin),
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'POST, OPTIONS'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 200, headers, body: '' };
    }

    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, headers, body: 'Method Not Allowed' };
    }

    // Require authentication
    const { error: authErr } = await requireAuth(event)
    if (authErr) return authErr

    try {
        const { cauzioneId, operationId: inputOperationId, orderId: inputOrderId, transactionId, parziale } = JSON.parse(event.body || '{}');
        // 19/12/2026 (fondo cauzione): sblocco PARZIALE. La cauzione e' stata
        // divisa: si sblocca solo `sblocca` della pre-autorizzazione di
        // `totale`, il resto resta a fondo per il noleggio successivo. Niente
        // ripieghi che sbloccherebbero tutto (corpo senza importo, rimborso).
        const sbloccaParziale = parziale && Number(parziale.sblocca) > 0 && Number(parziale.totale) > Number(parziale.sblocca)
            ? { sbloccaCents: Math.round(Number(parziale.sblocca) * 100), totale: Number(parziale.totale) }
            : null;

        // Risolvi operationId attivo (le preauth auto-rinnovate hanno il
        // current_operation_id nel metadata della riga nexi_transactions).
        let operationId = inputOperationId as string | null
        let orderId = (inputOrderId as string | null) || null
        // Importo e data della transazione: servono a riconoscere l'operazione
        // su Nexi anche quando la pre-auth NON e' legata a una cauzione
        // (pre-auth standalone creata dal tab Nexi).
        let txAmountCents: number | null = null
        let txRefDate: string | null = null
        if (transactionId) {
            const { data: tx } = await supabase
                .from('nexi_transactions')
                .select('metadata, order_id, amount_cents, created_at')
                .eq('id', transactionId)
                .maybeSingle()
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const txAny = tx as any
            if (!operationId) {
                operationId = txAny?.metadata?.current_operation_id
                    || txAny?.metadata?.operation_id
                    || txAny?.metadata?.operationId
                    || null
            }
            if (!orderId) orderId = txAny?.order_id || null
            txAmountCents = txAny?.amount_cents != null ? Number(txAny.amount_cents) : null
            txRefDate = txAny?.created_at || null
        }

        if (!operationId && !orderId) {
            return {
                statusCode: 400,
                headers,
                body: JSON.stringify({ error: 'operationId or orderId required' })
            };
        }

        console.log('[nexi-void-preauth] === VOID/REFUND REQUEST ===');
        console.log('[nexi-void-preauth] operationId (input):', operationId);
        console.log('[nexi-void-preauth] cauzioneId:', cauzioneId);

        // ── Dati della cauzione: servono per riconoscere l'operazione su Nexi ──
        // (importo + giorno). Senza, non si puo' distinguere la pre-auth giusta.
        let cauzioneImporto: number | null = null
        let cauzioneRefDate: string | null = null
        if (cauzioneId) {
            const { data: cz } = await supabase
                .from('cauzioni')
                // Solo colonne che esistono davvero (create_cauzioni_system.sql):
                // una colonna inventata farebbe fallire l'INTERA select e ci
                // lascerebbe senza importo per riconoscere l'operazione.
                .select('importo, created_at, data_restituzione_veicolo')
                .eq('id', cauzioneId)
                .maybeSingle()
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const czAny = cz as any
            cauzioneImporto = czAny?.importo != null ? Number(czAny.importo) : null
            // Per riconoscere l'operazione su Nexi serve l'importo pre-autorizzato intero.
            if (sbloccaParziale) cauzioneImporto = sbloccaParziale.totale
            cauzioneRefDate = czAny?.created_at || czAny?.data_restituzione_veicolo || null
        }

        // 2026-08-18 (segnalazione direzione: "failed to refund/void"). L'id
        // salvato sulla cauzione NON e' sempre un operationId Nexi: al momento
        // della creazione si salva `operationId || orderId`, e per le pre-auth
        // nate da link e' spesso l'ORDER id. Chiamare /operations/{orderId}/cancels
        // fallisce, e subito dopo falliva anche /refunds — da qui l'errore
        // generico. La cattura (nexi-capture-preauth) risolve gia' l'operazione
        // vera scandendo le AUTHORIZATION su Nexi: qui si fa lo stesso.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const randomCorrelation = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
            const r = Math.random() * 16 | 0
            return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16)
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let candidatiDiagnostica: any[] = []
        // 2026-09-12 — Importo e stato REALI dell'operazione, letti da Nexi.
        // Servono a due cose: mandare amount/currency nel corpo di cancels
        // (senza, Nexi risponde "An internal error occurred") e capire se
        // l'operazione e' ancora annullabile.
        let opAmountCents: number | null = null
        let opResult: string | null = null
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async function fetchOperation(opId: string): Promise<any | null> {
            try {
                const r = await fetch(`${NEXI_BASE_URL}/operations/${opId}`, {
                    headers: { 'X-Api-Key': NEXI_API_KEY, 'Correlation-Id': randomCorrelation() }
                })
                if (!r.ok) {
                    console.warn('[nexi-void-preauth] GET operation fallita:', r.status, (await r.text()).substring(0, 200))
                    return null
                }
                const d = await r.json()
                const op = d.operation || d
                if (op?.operationAmount != null) opAmountCents = Number(op.operationAmount)
                if (op?.operationResult) opResult = String(op.operationResult).toUpperCase()
                console.log('[nexi-void-preauth] Operazione su Nexi:', opId, 'stato', opResult, 'importo', opAmountCents)
                return op
            } catch (e) {
                console.warn('[nexi-void-preauth] GET operation errore:', e)
                return null
            }
        }
        async function resolveOperationId(): Promise<string | null> {
            const amountCents = cauzioneImporto != null ? Math.round(cauzioneImporto * 100) : txAmountCents
            const fromTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
            const toTime = new Date().toISOString()
            const opsUrl = `${NEXI_BASE_URL}/operations?fromTime=${encodeURIComponent(fromTime)}&toTime=${encodeURIComponent(toTime)}&maxRecords=500&operationType=AUTHORIZATION`
            const opsRes = await fetch(opsUrl, { headers: { 'X-Api-Key': NEXI_API_KEY, 'Correlation-Id': randomCorrelation() } })
            if (!opsRes.ok) {
                console.warn('[nexi-void-preauth] Operations lookup failed:', opsRes.status, (await opsRes.text()).substring(0, 200))
                return null
            }
            const opsData = await opsRes.json()
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const allOps: any[] = opsData.operations || []
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const isAuthorized = (op: any) => String(op.operationResult || '').toUpperCase() === 'AUTHORIZED'
            const wantedOrder = orderId || operationId
            // 1) per orderId, con importo coerente quando lo conosciamo
            const byOrder = allOps.filter(op => op.orderId === wantedOrder && (amountCents == null || !op.operationAmount || Number(op.operationAmount) === amountCents))
            const authByOrder = byOrder.find(op => isAuthorized(op) && (amountCents == null || Number(op.operationAmount) === amountCents)) || byOrder.find(isAuthorized)
            if (authByOrder?.operationId) {
                if (authByOrder.operationAmount != null) opAmountCents = Number(authByOrder.operationAmount)
                opResult = String(authByOrder.operationResult || '').toUpperCase() || opResult
                return authByOrder.operationId
            }
            // 2) ripiego SICURO: stessa cifra e stesso giorno, e SOLO se e' unica.
            //    Mai indovinare: si rischia di sbloccare la cauzione di un altro.
            if (amountCents != null) {
                const sameAmount = allOps.filter(op => isAuthorized(op) && Number(op.operationAmount) === amountCents)
                const refDate = cauzioneRefDate || txRefDate
                const refMs = refDate ? new Date(refDate).getTime() : NaN
                const sameDay = Number.isFinite(refMs)
                    ? sameAmount.filter(op => Math.abs(new Date(op.operationTime || 0).getTime() - refMs) <= 3 * 24 * 60 * 60 * 1000)
                    : sameAmount
                if (sameDay.length === 1) {
                    if (sameDay[0].operationAmount != null) opAmountCents = Number(sameDay[0].operationAmount)
                    opResult = String(sameDay[0].operationResult || '').toUpperCase() || opResult
                    return sameDay[0].operationId
                }
                candidatiDiagnostica = sameDay.slice(0, 10).map(op => ({ orderId: op.orderId, amount: op.operationAmount, time: op.operationTime, result: op.operationResult }))
            }
            if (candidatiDiagnostica.length === 0) {
                candidatiDiagnostica = allOps
                    .filter(op => amountCents == null || Number(op.operationAmount) === amountCents)
                    .slice(0, 10)
                    .map(op => ({ orderId: op.orderId, amount: op.operationAmount, time: op.operationTime, result: op.operationResult }))
            }
            return null
        }

        // Try /cancels first (for pre-auths not yet captured)
        // If that fails, try /refunds (for already captured or partial)
        const correlationId = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
            const r = Math.random() * 16 | 0
            return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16)
        })

        // 2026-09-12: con una pre-auth del tab Nexi (senza cauzione) la
        // descrizione diventava "Sblocco cauzione undefined".
        const cancelDescription = `Sblocco pre-autorizzazione ${cauzioneId || orderId || operationId}`;
        const importoCents = () => sbloccaParziale
            ? sbloccaParziale.sbloccaCents
            : (opAmountCents ?? (cauzioneImporto != null ? Math.round(cauzioneImporto * 100) : txAmountCents));

        // First attempt: cancel (void pre-auth) con l'id che abbiamo in casa.
        // 2026-09-12 — "An internal error occurred" sul tab Nexi: l'annullamento
        // partiva con la sola description. Nexi vuole amount + currency nel
        // corpo (come su captures) e senza risponde con l'errore generico.
        // Se anche con l'importo fallisce, si ritenta con il corpo minimo.
        const tryCancel = async (opId: string, corr: string, includeAmount = true) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const cancelPayload: any = { description: cancelDescription };
            const cents = importoCents();
            if (includeAmount && cents != null) {
                cancelPayload.amount = String(cents);
                cancelPayload.currency = 'EUR';
            }
            console.log('[nexi-void-preauth] Trying /cancels on', opId, 'payload', JSON.stringify(cancelPayload));
            const r = await fetch(`${NEXI_BASE_URL}/operations/${opId}/cancels`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Api-Key': NEXI_API_KEY,
                    'Correlation-Id': corr,
                    // 2026-08-18 — CAUSA REALE del fallimento (log: PS0074
                    // "Missing Idempotency header"). Nexi ESIGE l'header
                    // Idempotency-Key su cancels e refunds: senza, rifiuta con
                    // 400 a prescindere da chiave e operationId. La cattura
                    // (nexi-capture-preauth) lo mandava gia'; lo sblocco no, ed
                    // e' per questo che non ha mai funzionato.
                    'Idempotency-Key': corr
                },
                body: JSON.stringify(cancelPayload)
            });
            const t = await r.text();
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let d: any;
            try { d = JSON.parse(t); } catch { d = { raw: t }; }
            return { r, t, d };
        };

        // 2026-09-12 — "operationId mancante (passa transactionId o operationId
        // esplicito)": le pre-autorizzazioni nate da link hanno in casa SOLO
        // l'orderId, quindi il bottone Annulla usciva con 400 senza nemmeno
        // provare. Ora, quando l'operationId non c'e', lo si cerca su Nexi
        // partendo dall'orderId (stessa ricerca gia' usata come ripiego sotto).
        if (!operationId) {
            console.log('[nexi-void-preauth] Nessun operationId in casa: cerco l\'operazione su Nexi per orderId', orderId);
            const resolvedFirst = await resolveOperationId();
            if (!resolvedFirst) {
                const diagnostica = candidatiDiagnostica.length > 0
                    ? ` Pre-autorizzazioni trovate su Nexi per questo importo: ${JSON.stringify(candidatiDiagnostica)}.`
                    : ''
                return {
                    statusCode: 404,
                    headers,
                    body: JSON.stringify({
                        error: `Nessuna pre-autorizzazione attiva trovata su Nexi per l'ordine ${orderId || '—'}.${diagnostica}`,
                        orderId,
                        candidates: candidatiDiagnostica,
                    })
                };
            }
            operationId = resolvedFirst;
            console.log('[nexi-void-preauth] operationId risolto da orderId:', operationId);
        }

        // Stato reale prima di provare: se e' gia' annullata non c'e' niente da
        // fare, se e' gia' eseguita l'annullamento non e' possibile e si va
        // direttamente al rimborso.
        await fetchOperation(operationId);
        if (opResult && /VOID|CANCEL/.test(opResult) && sbloccaParziale) {
            return {
                statusCode: 409,
                headers,
                body: JSON.stringify({
                    error: 'La pre-autorizzazione risulta gia\' sbloccata per intero su Nexi: non c\'e\' una parte da tenere a fondo.',
                    operationId,
                })
            };
        }
        if (opResult && /VOID|CANCEL/.test(opResult)) {
            if (transactionId || orderId) {
                const qv = supabase
                    .from('nexi_transactions')
                    .update({ status: 'preauth_voided', metadata: { void_operation_id: operationId, already_voided: true } })
                if (transactionId) await qv.eq('id', transactionId); else await qv.eq('order_id', orderId)
            }
            if (cauzioneId) {
                await supabase.from('cauzioni').update({
                    stato: 'Sbloccata',
                    data_sblocco: new Date().toISOString(),
                    note: `Preautorizzazione gia' sbloccata su Nexi - Op: ${operationId}`,
                    updated_at: new Date().toISOString(),
                }).eq('id', cauzioneId)
            }
            return {
                statusCode: 200,
                headers,
                body: JSON.stringify({
                    success: true,
                    operationId,
                    alreadyVoided: true,
                    message: `Questa pre-autorizzazione risulta gia' sbloccata su Nexi (operazione ${operationId}). I fondi sono gia' tornati disponibili.`
                })
            };
        }

        let { r: response, t: responseText, d: responseData } = await tryCancel(operationId, correlationId);

        // Ritenta con il corpo minimo: alcune operazioni rifiutano l'importo.
        // Mai per uno sblocco parziale: senza importo Nexi sblocca tutto.
        if (!response.ok && importoCents() != null && !sbloccaParziale) {
            console.log('[nexi-void-preauth] /cancels con importo fallita, ritento senza importo...');
            ({ r: response, t: responseText, d: responseData } = await tryCancel(operationId, randomCorrelation(), false));
        }

        // 2026-08-18: se fallisce, PRIMA di dichiarare l'errore proviamo a
        // risolvere l'operazione vera su Nexi (l'id salvato e' spesso un
        // orderId) e ritentiamo l'annullamento con quello.
        if (!response.ok) {
            console.log('[nexi-void-preauth] /cancels fallita, provo a risolvere l\'operazione reale su Nexi...');
            const resolved = await resolveOperationId();
            if (resolved && resolved !== operationId) {
                console.log('[nexi-void-preauth] operationId risolto:', resolved, '(era', operationId + ')');
                operationId = resolved;
                ({ r: response, t: responseText, d: responseData } = await tryCancel(operationId, randomCorrelation()));
                if (!response.ok && importoCents() != null && !sbloccaParziale) {
                    ({ r: response, t: responseText, d: responseData } = await tryCancel(operationId, randomCorrelation(), false));
                }
            }
        }

        // If cancel fails, try refund
        if (!response.ok && !sbloccaParziale) {
            console.log('[nexi-void-preauth] /cancels failed, trying /refunds...');
            const refundCorrelationId = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
                const r = Math.random() * 16 | 0
                return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16)
            })

            // 2026-09-12: la query partiva anche senza cauzioneId (pre-auth del
            // tab Nexi) e il rimborso restava senza importo — rifiutato da Nexi.
            let refundCents: number | null = importoCents();
            if (cauzioneId) {
                const { data: cauzione } = await supabase
                    .from('cauzioni')
                    .select('importo')
                    .eq('id', cauzioneId)
                    .maybeSingle();
                if (cauzione?.importo) refundCents = Math.round(Number(cauzione.importo) * 100);
            }

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const refundPayload: any = {
                description: cancelDescription
            };
            if (refundCents != null) {
                refundPayload.amount = String(refundCents);
                refundPayload.currency = 'EUR';
            }

            response = await fetch(`${NEXI_BASE_URL}/operations/${operationId}/refunds`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Api-Key': NEXI_API_KEY,
                    'Correlation-Id': refundCorrelationId,
                    // Stesso obbligo di Idempotency-Key anche sul rimborso.
                    'Idempotency-Key': refundCorrelationId
                },
                body: JSON.stringify(refundPayload)
            });

            responseText = await response.text();
            try { responseData = JSON.parse(responseText); } catch { responseData = { raw: responseText }; }
        }

        console.log('[nexi-void-preauth] Response:', response.status, responseText.substring(0, 500));

        if (!response.ok) {
            console.error('[nexi-void-preauth] ERROR:', responseData);

            if (cauzioneId) {
                await supabase
                    .from('cauzioni')
                    .update({
                        note: `Errore sblocco: ${responseData.errors?.[0]?.description || response.statusText}`,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', cauzioneId);
            }

            // 2026-08-18: prima usciva solo "Void/refund failed" e non si capiva
            // NIENTE. Ora si dice cosa ha risposto Nexi, su quale operazione si e'
            // provato, e — se non l'abbiamo trovata — quali pre-autorizzazioni
            // dello stesso importo esistono davvero, con il loro stato.
            const nexiMsg = responseData.errors?.[0]?.description
                || responseData.errors?.[0]?.code
                || (typeof responseData.raw === 'string' ? responseData.raw.substring(0, 200) : '')
                || `HTTP ${response.status}`
            const diagnostica = candidatiDiagnostica.length > 0
                ? ` Pre-autorizzazioni trovate su Nexi per questo importo: ${JSON.stringify(candidatiDiagnostica)}.`
                : ''
            // Stato e importo letti su Nexi: senza, "internal error" non dice nulla.
            const statoOp = opResult
                ? ` Stato dell'operazione su Nexi: ${opResult}${opAmountCents != null ? ` (EUR ${(opAmountCents / 100).toFixed(2)})` : ''}. HTTP ${response.status}.`
                : ` HTTP ${response.status}.`
            // Su 401 il problema non e' l'operazione ma l'autenticazione: si dice
            // subito quale chiave e' stata usata, cosi' non si cerca dove non c'e'.
            const authHint = response.status === 401
                ? ` Chiave usata: ${NEXI_KEY_SOURCE}${NEXI_KEY_BOTH_SET ? (NEXI_KEY_DIFFERENT ? ' (le due chiavi Nexi configurate sono DIVERSE)' : ' (le due chiavi configurate sono identiche)') : ' (unica chiave configurata)'}. Un 401 qui significa che questa chiave non e' abilitata ad annullare questa operazione: va verificato con Nexi il terminale/permesso di storno.`
                : ''
            return {
                statusCode: response.status,
                headers,
                body: JSON.stringify({
                    error: `Nexi ha rifiutato lo sblocco dell'operazione ${operationId}: ${nexiMsg}.${statoOp}${diagnostica}${authHint}`,
                    operationId,
                    keySource: NEXI_KEY_SOURCE,
                    candidates: candidatiDiagnostica,
                })
            };
        }

        const voidOpId = responseData.operationId || operationId;

        // Update cauzione status (solo se la preauth era legata a una cauzione)
        if (cauzioneId) {
            const { error: updateError } = await supabase
                .from('cauzioni')
                .update({
                    stato: 'Sbloccata',
                    data_sblocco: new Date().toISOString(),
                    note: `Preautorizzazione sbloccata - Nexi Op: ${voidOpId}`,
                    updated_at: new Date().toISOString()
                })
                .eq('id', cauzioneId);

            if (updateError) throw updateError;
        }

        // Update nexi_transactions (sia per cauzioni che per preauth standalone
        // create dal tab Nexi). Match per transactionId se presente, altrimenti
        // per orderId.
        if (transactionId || orderId) {
            const q = supabase
                .from('nexi_transactions')
                .update({
                    status: 'preauth_voided',
                    metadata: { void_operation_id: voidOpId, void_response: responseData }
                })
            if (transactionId) {
                await q.eq('id', transactionId)
            } else if (orderId) {
                await q.eq('order_id', orderId)
            }
        }

        console.log('[nexi-void-preauth] SUCCESS: Pre-auth voided');

        return {
            statusCode: 200,
            headers,
            body: JSON.stringify({
                success: true,
                operationId: voidOpId,
                message: 'Preautorizzazione sbloccata con successo'
            })
        };

    } catch (error: any) {
        console.error('[nexi-void-preauth] Error:', error);
        return {
            statusCode: 500,
            headers,
            body: JSON.stringify({ error: error.message })
        };
    }
};

export { handler };
