import { Handler } from '@netlify/functions'
import { componiIndirizzo, viaConCivico } from './utils/indirizzoCliente'
import { createClient } from '@supabase/supabase-js'
import { generateFatturaXML, generateInvoiceFilename } from './xml-utils'
import { uploadInvoiceToAruba } from './aruba-utils'
import { generateInvoicePDF } from './invoice-pdf-utils'
import { renderTemplate } from './utils/messageTemplates'
import { requireAuth } from './require-auth'
import { computeRentalBillingDays } from './utils/computeRentalBillingDays'
import { hasApprovedOverride } from './utils/verifyOverride'
import { userHasRole } from './utils/adminRoles'
import { loadBusinessConfig } from './utils/businessConfig'
import { isFatturaPrincipale, isUscitaSdi, isNotaDiCredito, isPenaleODanno, TIPO_ESTENSIONE, TIPO_PARZIALE } from './utils/fatturaTipi'
import { funzioneFerma } from './utils/systemControl'
import { classificaRispostaGreenApi, classificaEccezioneGreenApi, leggiCorpo, rigaLogWhatsapp, type EsitoGreenApi } from './utils/esitoGreenApi'
import { percorsoStorage } from '../../src/utils/percorsoStorage'
import { nellaLinguaDelTelefono } from './utils/i18n'
import { isPrenotazioneTour } from '../../src/utils/prenotazioneTour'

const supabaseUrl = process.env.VITE_SUPABASE_URL!
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY!
const supabase = createClient(supabaseUrl, supabaseServiceKey)

/**
 * Load the IVA rate (%) from Centralina Pro
 * (centralina_pro_config.config.fiscal.vat_rate). Falls back to 22 if the
 * config row is missing, the fiscal section was never saved, or the value
 * is out of the [0, 100] range.
 */
/**
 * 2026-08-12 (roadmap #33): aliquota per TIPOLOGIA DI VOCE, presa da
 * Centralina Pro > Fiscale > "Aliquota IVA per tipologia".
 *
 * Prima lo 0% di danni, penali e cauzione era scritto in duro nel codice: in
 * Centralina compariva una sola aliquota (22%) e non c'era modo di cambiare le
 * altre. Ora ogni tipologia ha la sua, 0 compreso, e si modifica senza dev.
 *
 * Fallback: se la tipologia non e' configurata si usa `fallback` (per il
 * noleggio l'aliquota generale/di categoria, per danni e penali 0), cosi' una
 * configurazione incompleta non cambia il comportamento storico.
 */
async function loadVoiceVatResolver(serviceType?: string | null): Promise<(voiceKey: string, fallback: number) => number> {
    try {
        // La centralina e' una per business e mostra le stesse sezioni per
        // tutti: si legge la riga del business della prenotazione e si ricade
        // su `main` se quel business non ha impostato la voce.
        //
        // Si legge UNA volta sola e si restituisce un risolutore: prima ogni
        // tipologia faceva la sua query, e ora che le tipologie lette sono
        // sei invece di due sarebbero sei round-trip per fattura.
        const { business, main } = await loadBusinessConfig(supabase, serviceType)
        const pick = (cfg: Record<string, unknown> | null, voiceKey: string): number | null => {
            const fiscal = cfg?.fiscal as Record<string, unknown> | undefined
            const list = fiscal?.voice_vat_rates
            if (!Array.isArray(list)) return null
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const row = (list as any[]).find(r => r?.key === voiceKey)
            const rate = row?.rate
            // 0 e' un valore VALIDO qui (a differenza dell'aliquota generale,
            // dove uno 0 salvato per errore faceva emettere fatture a IVA 0).
            return (typeof rate === 'number' && rate >= 0 && rate <= 100) ? rate : null
        }
        // Riga cancellata dalla Centralina = si ricade sul fallback del
        // chiamante (l'aliquota generale/di categoria, o 0 per danni e penali).
        return (voiceKey: string, fallback: number) => {
            const fromBusiness = pick(business, voiceKey)
            if (fromBusiness !== null) return fromBusiness
            const fromMain = pick(main, voiceKey)
            if (fromMain !== null) return fromMain
            return fallback
        }
    } catch {
        // Config illeggibile: ogni voce usa il fallback del chiamante.
        return (_voiceKey: string, fallback: number) => fallback
    }
}

async function loadVatRate(categoryId?: string | null, serviceType?: string | null): Promise<number> {
    try {
        // Aliquota generale e per-categoria dal business della prenotazione,
        // con fallback su `main`: una categoria di barche vive su
        // business_mare, non su main, quindi cercarla solo li' non la trovava
        // mai e si ricadeva sempre sull'aliquota generale.
        const { business, main } = await loadBusinessConfig(supabase, serviceType)
        const cfg = (business ?? main) as Record<string, unknown> | null
        const mainCfg = main as Record<string, unknown> | null
        const fiscal = cfg?.fiscal as Record<string, unknown> | undefined
        const rate = fiscal?.vat_rate
        // 2026-07-20: 0 NON e' un'aliquota valida per noleggio/servizi (solo
        // danni/penali sono IVA 0, gestiti a parte). Un vat_rate 0 salvato per
        // errore/glitch faceva emettere fatture noleggio a IVA 0. Trattiamo 0
        // (o non-numero) come "non impostato" → default 22.
        const mainRate = (mainCfg?.fiscal as Record<string, unknown> | undefined)?.vat_rate
        const general = (typeof rate === 'number' && rate > 0 && rate <= 100) ? rate
            : (typeof mainRate === 'number' && mainRate > 0 && mainRate <= 100) ? mainRate
            : 22
        // 2026-07-24 (roadmap 33): aliquota IVA PER CATEGORIA se impostata in
        // Centralina (categories[].vat_rate). Vuoto/0 → usa l'IVA generale.
        if (categoryId) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const cats = (cfg?.categories as any[]) || []
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const cat = cats.find((c: any) => c?.id === categoryId)
            const cr = cat?.vat_rate
            if (typeof cr === 'number' && cr > 0 && cr <= 100) return cr
        }
        return general
    } catch {
        return 22
    }
}

// Categoria del veicolo della prenotazione (per l'IVA per-categoria).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function resolveBookingCategory(booking: any): Promise<string | null> {
    const fromDetails = booking?.booking_details?.vehicle?.category
        || booking?.booking_details?.vehicle_category
        || booking?.category
    if (typeof fromDetails === 'string' && fromDetails.trim()) return fromDetails.trim()
    if (booking?.vehicle_id) {
        try {
            const { data: v } = await supabase.from('vehicles').select('category').eq('id', booking.vehicle_id).maybeSingle()
            if (v?.category) return String(v.category)
        } catch { /* ignore */ }
    }
    return null
}

/**
 * Read Centralina Pro → Fiscale → Metodi di pagamento and decide if a fattura
 * should be auto-generated for a booking paid with `paymentMethod`. The admin
 * UI stores booking.payment_method as the LABEL (e.g. "Contanti", "Bonifico",
 * "Carta di Credito / bancomat"), so we match by case-insensitive label.
 * Defaults to `true` (current behaviour) when:
 *   - the config row is missing
 *   - the fiscal.payment_methods array hasn't been saved yet
 *   - the booking's payment_method is empty / not found in the list
 * so legacy bookings and unknown labels still get a fattura.
 */
async function shouldAutoInvoice(paymentMethodRaw: string | null | undefined, serviceType?: string | null): Promise<boolean> {
    const label = (paymentMethodRaw || '').trim().toLowerCase()
    if (!label) return true
    try {
        // 2026-08-14 (roadmap #16): riga del business della prenotazione, con
        // fallback su `main`. Prima leggeva sempre `main`, quindi la spunta
        // "Fattura" messa sul Mare o sul Lavaggio non aveva alcun effetto: la
        // decisione veniva presa con le regole del Noleggio Terra.
        const { business, main } = await loadBusinessConfig(supabase, serviceType)
        const listaDi = (cfg: Record<string, unknown> | null): unknown[] | null => {
            const fiscal = cfg?.fiscal as Record<string, unknown> | undefined
            const l = fiscal?.payment_methods
            return Array.isArray(l) && l.length > 0 ? l : null
        }
        const list = listaDi(business) ?? listaDi(main)
        if (!list) return true
        const match = list.find((m: any) => {
            if (!m || typeof m !== 'object') return false
            const ml = String(m.label || '').trim().toLowerCase()
            const mk = String(m.key || '').trim().toLowerCase()
            return ml === label || mk === label
        }) as { auto_invoice?: boolean } | undefined
        if (!match) return true
        return match.auto_invoice !== false
    } catch (e) {
        console.warn('[shouldAutoInvoice] config lookup failed, defaulting to true', e)
        return true
    }
}

const GREEN_API_INSTANCE_ID = process.env.GREEN_API_INSTANCE_ID
const GREEN_API_TOKEN = process.env.GREEN_API_TOKEN

// Invoicetronic SDI Configuration
const INVOICETRONIC_API_KEY = process.env.INVOICETRONIC_API_KEY || ''
const INVOICETRONIC_BASE_URL = process.env.INVOICETRONIC_BASE_URL || 'https://api.invoicetronic.com/v1'

/**
 * L'invio del PDF su WhatsApp si PRENOTA, non si ripete.
 *
 * 2026-09-09. Sulla stessa prenotazione arrivano piu' chiamate a questa
 * function: la pagina di successo del sito (Sito/pages/PaymentSuccessPage.tsx),
 * il callback Nexi — che Nexi ripete finche' non riceve un 200 —,
 * post-booking-webhook, il cron di riconciliazione e il "segna pagato"
 * dell'operatore. La FATTURA resta una sola (indice unico + ramo
 * `existingInvoice`), ma il blocco finale che genera il PDF e lo manda su
 * WhatsApp veniva eseguito da TUTTE: una riga in Fatture, tanti messaggi al
 * cliente. L'unico freno che c'era — la fattura gia' uscita verso SDI —
 * copre solo chi ha codice fiscale o P.IVA: un privato senza codice fiscale
 * resta 'draft' per sempre e riceveva il PDF ad ogni chiamata.
 *
 * Prenotare = scrivere `pdf_whatsapp_inviato_at` SOLO se e' ancora NULL.
 * Chi si prende la riga manda, gli altri saltano. L'idempotenza sta qui
 * dentro, non nei chiamanti, che sono troppi per fidarsi.
 *
 * Se la colonna non esiste ancora (migrazione 20260909_fattura_whatsapp_una_volta
 * non passata) si manda comunque: meglio un doppione che una fattura che non
 * arriva mai al cliente.
 */
async function riservaInvioWhatsappFattura(invoiceId: string): Promise<boolean> {
    try {
        const { data, error } = await supabase
            .from('fatture')
            .update({ pdf_whatsapp_inviato_at: new Date().toISOString() })
            .eq('id', invoiceId)
            .is('pdf_whatsapp_inviato_at', null)
            .select('id')

        if (error) {
            if (String((error as any).code) === '42703') {
                console.warn('[Invoice] colonna pdf_whatsapp_inviato_at assente — invio senza protezione dai doppioni')
                return true
            }
            console.error('[Invoice] Prenotazione invio WhatsApp fallita:', error.message)
            return true
        }

        if (!data || data.length === 0) {
            console.log(`[Invoice] PDF gia' inviato su WhatsApp per la fattura ${invoiceId} — non lo rimando`)
            return false
        }
        return true
    } catch (err: any) {
        console.error('[Invoice] Prenotazione invio WhatsApp, errore inatteso:', err?.message)
        return true
    }
}

/**
 * Invio fallito: si rilascia la prenotazione, altrimenti la fattura resterebbe
 * marcata come inviata e il cliente non riceverebbe mai il PDF.
 */
async function rilasciaInvioWhatsappFattura(invoiceId: string): Promise<void> {
    try {
        await supabase.from('fatture').update({ pdf_whatsapp_inviato_at: null }).eq('id', invoiceId)
    } catch {
        // Il rilascio e' un di piu': se fallisce si perde solo un rinvio.
    }
}

/**
 * 01/10/2026: l'invio del PDF fattura su WhatsApp non lasciava traccia in
 * sent_messages_log (ne' riuscito ne' fallito). Stessa riga di
 * send-whatsapp-notification; non lancia mai.
 */
async function registraLogPdfFattura(
    invoice: { numero_fattura?: string | null; customer_name?: string | null },
    telefono: string,
    caption: string,
    esito: EsitoGreenApi,
): Promise<void> {
    try {
        const testo = [`Fattura ${invoice.numero_fattura || ''} (PDF)`.trim(), caption].filter(Boolean).join('\n\n')
        const { error } = await supabase.from('sent_messages_log').insert(rigaLogWhatsapp({
            nome: invoice.customer_name, telefono, testo, etichetta: 'Fattura PDF', esito,
        }))
        if (error) console.error('[Invoice] Log invio PDF non riuscito:', error.message)
    } catch (e: any) {
        console.error('[Invoice] Log invio PDF non riuscito:', e?.message)
    }
}

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return {
            statusCode: 405,
            body: JSON.stringify({ error: 'Method not allowed' })
        }
    }

    // Parse body FIRST so wallet/membership purchase callbacks (server-to-server
    // from the website after a Nexi success) can take a capability-based path
    // without a Supabase JWT / admin token. Booking flow still requires auth.
    let body: Record<string, any> = {}
    try { body = JSON.parse(event.body || '{}') } catch { /* keep {} */ }
    const {
        bookingId,
        includeIVA = true,
        extensionAmount,
        includePenalties = false,
        includeExtensions,
        purchaseType,
        purchaseId,
        purchaseData,
        customerId: explicitCustomerId,
        // 2026-09-01: chiave di idempotenza facoltativa, per i flussi che NON
        // hanno una fattura principale su cui appoggiarsi — le estensioni, che
        // creano sempre una riga nuova. Il callback Nexi puo' arrivare piu'
        // volte per lo stesso pagamento (il gestore riprova finche' non riceve
        // 200) e ogni arrivo emetteva un'altra fattura di estensione. Passando
        // qui l'identita' del pagamento (`nexi:<order_id>`) o dell'estensione
        // (`estensione:<bookingId>:<indice>`) la seconda chiamata ritrova la
        // fattura gia' emessa invece di crearne una gemella.
        idempotencyKey,
        // 28/09/2026: l'ordine Nexi dalla cui pagina di esito arriva la
        // richiesta (sito, PaymentSuccessPage via generate-fattura). Vedi il
        // controllo prima della ricerca della fattura principale.
        nexiOrderId,
        // 14/10/2026: fattura PARZIALE (€ lordi) della prenotazione — da
        // "In attesa di pagamento" > Genera fattura parziale. Non tocca la
        // principale: crea una riga tipo 'parziale' per questo importo.
        importoParziale,
    } = body

    // ── WALLET / CREDIT RECHARGE FATTURA (no auth required) ───────────────
    // Fired by website/generate-fattura.ts as a proxy from nexi-callback.js
    // when a wallet recharge payment succeeds. The purchaseId uuid + the
    // payment_status='succeeded' row in credit_wallet_purchases act as the
    // capability — no admin token needed (and website doesn't have one set).
    if (purchaseType === 'wallet_purchase' && purchaseId) {
        return handleWalletPurchaseFattura(purchaseId, purchaseData, !!includeIVA)
    }

    // ── FATTURA DR7 CLUB (senza autenticazione, stessa capability) ────────
    // 06/09/2026 — l'iscrizione al Club pagava e non riceveva niente.
    // nexi-callback chiamava questa funzione con purchaseType
    // 'membership_purchase', che qui non esisteva: senza bookingId e senza
    // header di autorizzazione la richiesta cadeva nel 401 poco sotto. E
    // siccome la chiamata era a vuoto (nessun controllo sulla risposta), nei
    // log restava scritto "Fattura generated for membership" mentre nel
    // database non c'era nulla.
    if (purchaseType === 'membership_purchase' && purchaseId) {
        return handleMembershipPurchaseFattura(purchaseId, purchaseData, !!includeIVA)
    }

    // ── FATTURA PREVENDITA (14/09/2026) ──────────────────────────────────
    // Stessa capability delle altre due: l'id della riga pagata al posto del
    // token. La chiama il sito (prevendite-finalizza) quando l'acquisto di un
    // pacchetto di utilizzi va a buon fine.
    if (purchaseType === 'prevendita_purchase' && purchaseId) {
        return handlePrevenditaFattura(purchaseId, purchaseData, !!includeIVA)
    }

    // Booking flow — require admin auth UNLESS this is a server-to-server
    // callback from the website's nexi-callback.js. The website doesn't have
    // ADMIN_API_TOKEN set in its Netlify env, so every booking fattura call
    // from there was failing 401 — silently — and no website Nexi booking
    // was getting a fattura. Capability check: a real bookingId whose row
    // has payment_status IN (paid/completed/succeeded) IS a valid caller.
    // The endpoint still rejects unpaid bookings below (line ~57) and is
    // idempotent against existing invoices, so this can't double-charge.
    const hasAuthHeader = !!(event.headers?.authorization || event.headers?.Authorization)
    let emailChiamante: string | null = null
    if (hasAuthHeader) {
        const { user: utenteAuth, error: authErr } = await requireAuth(event)
        if (authErr) return authErr
        emailChiamante = utenteAuth?.email || null
    } else if (!bookingId) {
        // No auth and no bookingId — reject (no legitimate use case)
        return { statusCode: 401, body: JSON.stringify({ error: 'Missing Authorization header' }) }
    }
    // else: no auth but has bookingId → proceed; the payment_status guard
    // below (line ~57) is the capability check.

    // ── FATTURA LINK PAGAMENTO CLIENTE (19/11/2026) ──────────────────────
    // Link creato dal tab Clienti, senza prenotazione: il cliente pagava e
    // la fattura non partiva mai (nessuno la agganciava). Solo con
    // autenticazione (callback Nexi con ADMIN_API_TOKEN, o il gestionale).
    // purchaseId = una transazione; customerId = tutte quelle del cliente
    // rimaste in attesa perche' mancavano i dati di fatturazione.
    if (purchaseType === 'link_cliente') {
        if (!hasAuthHeader) return { statusCode: 401, body: JSON.stringify({ error: 'Missing Authorization header' }) }
        return handleLinkClienteFattura(purchaseId || null, explicitCustomerId || null)
    }

    try {

        if (!bookingId) {
            return {
                statusCode: 400,
                body: JSON.stringify({ error: 'Booking ID is required' })
            }
        }

        // Fetch booking details
        const { data: booking, error: bookingError } = await supabase
            .from('bookings')
            .select('*')
            .eq('id', bookingId)
            .single()

        if (bookingError || !booking) {
            return {
                statusCode: 404,
                body: JSON.stringify({ error: 'Booking not found' })
            }
        }

        // Aliquota IVA dinamica da Centralina Pro: per-categoria del veicolo se
        // impostata (Categorie & Fascia > IVA per categoria), altrimenti generale.
        const bookingCategory = await resolveBookingCategory(booking)
        const dynamicVatRate = await loadVatRate(bookingCategory, booking.service_type)
        // roadmap #33: aliquota per TIPOLOGIA di voce (Centralina Pro > Fiscale).
        // Ogni tipologia ricade sull'aliquota generale/di categoria se non e'
        // configurata, quindi chi non tocca nulla fattura esattamente come prima.
        const voiceVat = await loadVoiceVatResolver(booking.service_type)

        // Guard: never generate fattura for unpaid bookings.
        // 2026-08-09 (roadmap #43, "avviso sempre, blocco mai"): superabile con
        // autorizzazione OTP della direzione. Il client avvisa, ottiene l'OTP e
        // ripassa qui con `overrideId`; il server NON si fida della parola del
        // client e rilegge l'autorizzazione dal database (stato, scadenza e
        // codice devono corrispondere). Senza questo controllo lato server
        // l'operatore avrebbe ottenuto l'OTP e poi comunque un 400.
        const paymentStatus = booking.payment_status || ''
        if (paymentStatus !== 'paid' && paymentStatus !== 'completed' && paymentStatus !== 'succeeded') {
            // 14/10/2026: chi ha il tag role:bypass-otp non riceve mai l'OTP (il
            // client gli da' un id "bypass_..." che non esiste a database): stessa
            // regola dell'auto-approvazione di limitation-override-otp, verificata
            // qui sul token, non sulla parola del client.
            const authorized = await hasApprovedOverride(supabase, body.overrideId, 'fattura.booking_non_pagato')
                || (!!emailChiamante && await userHasRole(emailChiamante, 'bypass-otp'))
            if (!authorized) {
                console.log(`[Invoice] Skipping — booking ${bookingId} not paid (status: ${paymentStatus})`)
                return {
                    statusCode: 400,
                    body: JSON.stringify({
                        error: 'Booking non pagato. Fattura non generata.',
                        overridable: true,
                        overrideCode: 'fattura.booking_non_pagato',
                    })
                }
            }
            console.log(`[Invoice] Booking ${bookingId} non pagato (${paymentStatus}) ma AUTORIZZATO dalla direzione — procedo`)
        }

        // Guard: never generate fattura for Wallet / Credit / Gift Card payments.
        // Covers every label variant the codebase writes: "Credit Wallet" (admin UI),
        // "credit_wallet" (legacy snake_case), "Wallet", "credit", "Gift Card", etc.
        const paymentMethod = (booking.payment_method || '').toLowerCase().trim()
        const isWalletOrGift =
            paymentMethod === 'wallet'
            || paymentMethod === 'credit'
            || paymentMethod === 'credit wallet'
            || paymentMethod === 'credit_wallet'
            || paymentMethod === 'creditwallet'
            || paymentMethod === 'gift card'
            || paymentMethod === 'gift_card'
            || paymentMethod === 'giftcard'
            || paymentMethod.includes('wallet')
            || paymentMethod.includes('gift')
        if (isWalletOrGift) {
            console.log(`[Invoice] Skipping — booking ${bookingId} paid via "${booking.payment_method}" (no fattura for Wallet/Gift Card/Credit)`)
            return {
                statusCode: 200,
                body: JSON.stringify({ message: 'Fattura non prevista per pagamenti con Wallet o Gift Card', skipped: true })
            }
        }

        // Centralina Pro → Fiscale → Metodi di pagamento: rispetta la spunta
        // "Fattura". Se la direzione ha disattivato l'auto-fattura per questo
        // metodo (es. Contanti, Bonifico privato), salta la generazione.
        if (!(await shouldAutoInvoice(booking.payment_method, booking.service_type))) {
            console.log(`[Invoice] Skipping — Centralina Pro disattiva auto-fattura per metodo "${booking.payment_method}"`)
            return {
                statusCode: 200,
                body: JSON.stringify({
                    message: `Fattura disattivata da Centralina Pro per metodo "${booking.payment_method}"`,
                    skipped: true,
                    reason: 'auto_invoice_disabled',
                })
            }
        }

        // Niente fattura su importi a 0 — quando admin segna un servizio
        // in omaggio (lavaggio/noleggio gratis), price_total e' 0 → la
        // fattura non ha senso (niente da fatturare, IVA 0). Skip definitivo
        // a prescindere da chi chiama (UI o callback Nexi).
        if (!extensionAmount && (!booking.price_total || booking.price_total <= 0)) {
            console.log(`[Invoice] Skipping — booking.price_total e' 0 (servizio in omaggio)`)
            return {
                statusCode: 200,
                body: JSON.stringify({
                    message: 'Prezzo 0 — nessuna fattura generata (servizio in omaggio)',
                    skipped: true,
                    reason: 'zero_price',
                })
            }
        }

        // Test vehicle: generate fattura + WhatsApp PDF, but skip SDI
        const vehicleName = (booking.vehicle_name || booking.booking_details?.vehicle?.name || '').toLowerCase()
        const vehiclePlate = (booking.vehicle_plate || booking.booking_details?.vehicle_plate || booking.booking_details?.vehicle?.plate || '').toUpperCase()
        const isTestVehicle = vehicleName === 'test' || vehiclePlate.startsWith('TEST')

        // Fetch customer data with robust fallback (Logic from generate-contract.ts)
        const bookingDetails = booking.booking_details || {}
        // Priority order:
        // 1. explicitCustomerId (frontend passa l'id esplicito — bypass affidabile per azienda)
        // 2. booking.booking_details.customer.customerId (admin-created bookings)
        // 3. booking.user_id (website bookings)
        // 4. booking.customer_id (legacy)
        const customerId = explicitCustomerId || bookingDetails.customer?.customerId || booking.user_id || booking.customer_id

        console.log('=== INVOICE GENERATION DEBUG ===')
        console.log('Booking ID:', bookingId)
        console.log('Looking for Customer ID:', customerId, 'explicit?', !!explicitCustomerId)
        console.log('Booking Email:', booking.customer_email)

        let customerData: any = null

        // 1. Try by all possible IDs (explicit first, poi i fallback)
        const idsToTry = [
            explicitCustomerId,
            bookingDetails.customer?.customerId,
            booking.user_id,
            booking.customer_id
        ].filter((id: any) => id && id !== 'undefined')
        // Remove duplicates
        const uniqueIds = [...new Set(idsToTry)]

        for (const tryId of uniqueIds) {
            if (customerData) break
            console.log(`[Invoice] Trying customer lookup by ID: ${tryId}`)
            // Try by table PK first
            const { data, error: customerError } = await supabase
                .from('customers_extended')
                .select('*')
                .eq('id', tryId)
                .single()

            if (data) {
                customerData = data
                console.log(`✅ Found customer by ID: ${tryId}`)
            } else {
                if (customerError) console.warn(`Customer fetch error for ID ${tryId}:`, customerError.message)
                // Fallback: try by user_id (auth user ID — for website bookings)
                const { data: dataByUserId } = await supabase
                    .from('customers_extended')
                    .select('*')
                    .eq('user_id', tryId)
                    .maybeSingle()
                if (dataByUserId) {
                    customerData = dataByUserId
                    console.log(`✅ Found customer by user_id: ${tryId}`)
                }
            }
        }

        // Resolve customer info from booking or booking_details fallback
        const resolvedEmail = booking.customer_email || booking.booking_details?.customer?.email
        const resolvedPhone = booking.customer_phone || booking.booking_details?.customer?.phone

        // 2. Fallback: Try by email in customers_extended.
        // 2026-06-25: match CASE-INSENSITIVE (ilike) + limit/maybeSingle — prima
        // .eq().single() falliva se la mail della prenotazione aveva case diverso
        // dal profilo (es. tour pagato senza user_id collegato): CF/indirizzo del
        // cliente registrato non venivano trovati -> "Indirizzo obbligatorio".
        // Preferisce il profilo collegato a un account (user_id non nullo).
        if (!customerData && resolvedEmail) {
            console.log('Fallback: Fetching by email (ilike) from customers_extended...')
            const { data } = await supabase
                .from('customers_extended')
                .select('*')
                .ilike('email', resolvedEmail)
                .order('user_id', { ascending: false, nullsFirst: false })
                .limit(1)
                .maybeSingle()

            if (data) {
                customerData = data
                console.log('✅ Found customer by Email (extended, ilike)')
            }
        }

        // 2b. Fallback: Try by customer_name in customers_extended.
        // 2026-05-19: prima provo nome azienda (denominazione/ragione_sociale)
        // perche' per i clienti azienda nome+cognome sono NULL e l'unico hit
        // possibile e' tramite il nome societa'. Senza questo le fatture azienda
        // fallivano con "Indirizzo obbligatorio" anche con dati completi.
        if (!customerData && booking.customer_name) {
            console.log(`Fallback: Fetching by name from customers_extended: ${booking.customer_name}`)
            const fullName = booking.customer_name.trim()
            // Cerca prima come azienda (denominazione o ragione_sociale)
            const { data: aziendaMatch } = await supabase
                .from('customers_extended')
                .select('*')
                .or(`denominazione.ilike.${fullName},ragione_sociale.ilike.${fullName}`)
                .limit(1)
                .maybeSingle()
            if (aziendaMatch) {
                customerData = aziendaMatch
                console.log('✅ Found customer by Denominazione/RagioneSociale (azienda)')
            } else {
                // Poi prova persona fisica (nome+cognome)
                const nameParts = fullName.split(/\s+/)
                if (nameParts.length >= 2) {
                    const nome = nameParts.slice(0, -1).join(' ')
                    const cognome = nameParts[nameParts.length - 1]
                    const { data } = await supabase
                        .from('customers_extended')
                        .select('*')
                        .ilike('nome', nome)
                        .ilike('cognome', cognome)
                        .limit(1)
                        .maybeSingle()
                    if (data) {
                        customerData = data
                        console.log('✅ Found customer by Name (persona fisica)')
                    }
                }
            }
        }

        // 3. Fallback: Try basic customers table
        if (!customerData && resolvedEmail) {
            console.log('Fallback: Fetching by email from basic customers...')
            const { data } = await supabase
                .from('customers')
                .select('*')
                .eq('email', resolvedEmail)
                .single()

            if (data) {
                console.log('✅ Found customer by Email (basic)')
                // Map basic customer to extended format roughly
                customerData = {
                    ...data,
                    fullName: data.full_name,
                    nome: data.full_name,
                    email: data.email,
                    telefono: data.phone,
                    indirizzo: data.notes, // Sometimes notes contain address? Or we just use what we have.
                    // metadata might have info
                    indirizzo_residenza: data.metadata?.address,
                    citta_residenza: data.metadata?.city,
                    codice_postale: data.metadata?.zip,
                    codiceFiscale: data.metadata?.taxCode || data.metadata?.fiscalCode
                }
            }
        }

        console.log('Final Customer Data present:', !!customerData)

        // Ensure customerData is at least an empty object if null, to avoid crashes later? 
        // No, we handle null checks downstream. Except we want to merge booking details if customerData is missing.

        if (!customerData) {
            console.log('⚠️ No customer record found. Will use booking details.')
            // We don't construct a fake object here because the downstream logic
            // explicitly checks "if (customerData) { ... } else { ... use booking details ... }"
            // But wait, my downstream logic in previous step was:
            // "if ((!fullAddress ...) && bookingCustomer.address)"
            // So we are good.
        }
        console.log('=== END DEBUG ===')

        // Build complete customer address
        let fullAddress = ''
        // bookingDetails is already declared above
        const bookingCustomer = bookingDetails.customer || {}

        // 2026-09-12: al checkout del sito un privato puo' premere "Fattura a
        // un'azienda". In quel caso la fattura e' intestata alla societa'
        // scelta li', non al cliente che ha pagato, e l'indirizzo e' la SEDE
        // LEGALE: vale la stessa regola dei clienti azienda del gestionale.
        const fatturaRichiesta = (bookingDetails.fattura || {}) as Record<string, any>
        const fatturaAzienda = fatturaRichiesta.tipo_cliente === 'azienda'
            && String(fatturaRichiesta.ragione_sociale || '').trim() !== ''

        // 1. Try customerData from database
        if (customerData) {
            const addressParts = []
            // 2026-06-20: AZIENDA -> SEMPRE la SEDE LEGALE, MAI i campi personali
            // (indirizzo/numero_civico/codice_postale/citta_residenza/
            // provincia_residenza). Quei campi sono della persona fisica e possono
            // restare sul record azienda (dati condivisi o vecchio merge
            // persona<->azienda): la fattura prendeva l'indirizzo PERSONALE invece
            // di quello AZIENDALE. Persona/PA mantengono i campi anagrafici.
            const isBusiness = customerData.tipo_cliente === 'azienda'
            const sedeAzienda = isBusiness
                ? (customerData.sede_legale || customerData.sede_operativa || '')
                : ''
            // 2026-08-17: rete di sicurezza per i record azienda STORICI, creati
            // prima che la sede legale fosse obbligatoria nel form cliente. Con
            // la sede legale presente non cambia nulla (vince sempre lei, come
            // dal 20/06); senza, invece di rifiutare la fattura si ripiega sui
            // campi anagrafici. Meglio una fattura con l'unico indirizzo che il
            // record possiede che nessuna fattura.
            const usaAnagrafica = !isBusiness || !sedeAzienda
            // Check various potential address fields
            const street = isBusiness
                ? (sedeAzienda || customerData.indirizzo || customerData.address || customerData.street || '')
                : (customerData.indirizzo || customerData.sede_legale || customerData.address || customerData.street || '')
            const num = usaAnagrafica ? (customerData.numero_civico || customerData.streetNumber || '') : ''
            const zip = usaAnagrafica ? (customerData.codice_postale || customerData.cap || customerData.zipCode || customerData.zip || '') : ''
            const city = usaAnagrafica ? (customerData.citta_residenza || customerData.citta || customerData.city || '') : ''
            const prov = usaAnagrafica ? (customerData.provincia_residenza || customerData.provincia || customerData.province || '').toUpperCase().trim() : ''

            if (street) {
                // 01/10/2026: il civico non si accoda se la via lo contiene gia'
                // ("Via Dante Alighieri, N. 56" + 56 usciva "N. 56 56").
                addressParts.push(viaConCivico(street, num))
            }

            if (city || zip) {
                let cityLine = ''
                if (zip) cityLine += zip
                if (city) cityLine += (cityLine ? ' ' : '') + city
                if (prov) cityLine += ` (${prov})`
                if (cityLine) addressParts.push(cityLine)
            }

            fullAddress = addressParts.join(', ')
        }

        // 2. Fallback to booking details if address empty. Supporta sia i nomi
        // legacy (address/city/zip) sia quelli usati dai form servizi
        // (lavaggio/meccanica): indirizzo/numeroCivico/cittaResidenza/
        // codicePostale/provinciaResidenza. Senza questo i lavaggi/meccanica
        // pagati con carta NON producevano fattura (indirizzo del cliente vuoto).
        if (!fullAddress || fullAddress.trim() === '') {
            const bStreet = bookingCustomer.indirizzo || bookingCustomer.address || bookingCustomer.street || ''
            const bNum = bookingCustomer.numeroCivico || bookingCustomer.numero_civico || bookingCustomer.streetNumber || ''
            const bZip = bookingCustomer.codicePostale || bookingCustomer.cap || bookingCustomer.zip || ''
            const bCity = bookingCustomer.cittaResidenza || bookingCustomer.citta || bookingCustomer.city || ''
            const bProv = (bookingCustomer.provinciaResidenza || bookingCustomer.provincia || '').toUpperCase().trim()
            const parts: string[] = []
            if (bStreet) parts.push(viaConCivico(bStreet, bNum)) // 01/10/2026: niente civico doppio
            if (bCity || bZip) {
                let line = ''
                if (bZip) line += bZip
                if (bCity) line += (line ? ' ' : '') + bCity
                if (bProv) line += ` (${bProv})`
                if (line) parts.push(line)
            }
            fullAddress = parts.join(', ')
        }

        // Fattura all'azienda: sede legale al posto dell'indirizzo del cliente.
        if (fatturaAzienda) {
            const indirizzoAzienda = componiIndirizzo({
                via: fatturaRichiesta.sede_legale || fatturaRichiesta.indirizzo || '',
                civico: '',
                cap: fatturaRichiesta.cap || '',
                citta: fatturaRichiesta.citta || '',
                provincia: fatturaRichiesta.provincia || '',
            })
            if (indirizzoAzienda) fullAddress = indirizzoAzienda
        }

        // Ensure tax fields are robustly fetched
        const taxCode = (fatturaAzienda
            ? (fatturaRichiesta.codice_fiscale || '')
            : (customerData?.codiceFiscale || customerData?.codice_fiscale || customerData?.tax_code || bookingCustomer.taxCode || bookingCustomer.codiceFiscale || '')
        ).toUpperCase().trim()
        const vatNumber = (fatturaAzienda
            ? (fatturaRichiesta.partita_iva || '')
            : (customerData?.partitaIva || customerData?.partita_iva || customerData?.vat_number || bookingCustomer.vatNumber || bookingCustomer.pIva || '')
        ).toUpperCase().trim()

        // Debug: log what was found for diagnostics
        const debugInfo = {
            customerId,
            customerFound: !!customerData,
            customerTable: customerData ? 'customers_extended' : 'none',
            dbFields: customerData ? {
                indirizzo: customerData.indirizzo || null,
                numero_civico: customerData.numero_civico || null,
                codice_postale: customerData.codice_postale || null,
                citta_residenza: customerData.citta_residenza || null,
                provincia_residenza: customerData.provincia_residenza || null,
                codice_fiscale: customerData.codice_fiscale || null,
                partita_iva: customerData.partita_iva || null,
            } : null,
            resolvedAddress: fullAddress,
            resolvedTaxCode: taxCode,
            resolvedVat: vatNumber,
            bookingCustomerKeys: Object.keys(bookingCustomer),
        }
        console.log('[Invoice] Validation debug:', JSON.stringify(debugInfo))

        // VALIDATION: Mandatory fields check
        if (!fullAddress || fullAddress.trim() === '') {
            return {
                statusCode: 400,
                body: JSON.stringify({
                    error: 'Client data incomplete',
                    message: 'Indirizzo cliente obbligatorio. Aggiorna il profilo cliente o la prenotazione.',
                    details: `Address is missing. Debug: customerId=${customerId}, customerFound=${!!customerData}, dbIndirizzo=${customerData?.indirizzo || 'NULL'}, dbCitta=${customerData?.citta_residenza || 'NULL'}`
                })
            }
        }
        if (!taxCode && !vatNumber) {
            return {
                statusCode: 400,
                body: JSON.stringify({
                    error: 'Client data incomplete',
                    message: 'Codice Fiscale o Partita IVA obbligatorio. Aggiorna il profilo cliente.',
                    details: `Tax Code/VAT missing. Debug: customerId=${customerId}, customerFound=${!!customerData}, dbCF=${customerData?.codice_fiscale || 'NULL'}, dbPIVA=${customerData?.partita_iva || 'NULL'}`
                })
            }
        }

        // Chiave di idempotenza: se questa esatta emissione e' gia' passata di
        // qui, si restituisce la fattura di allora. Vale soprattutto per le
        // estensioni, che altrimenti non hanno nulla che le identifichi.
        const chiaveIdempotenza = typeof idempotencyKey === 'string' && idempotencyKey.trim()
            ? idempotencyKey.trim().slice(0, 200)
            : null
        if (chiaveIdempotenza) {
            const { data: giaEmessa, error: erroreChiave } = await supabase
                .from('fatture')
                .select('*')
                .eq('fattura_dedup_key', chiaveIdempotenza)
                .maybeSingle()
            // Stesso ripiego dell'inserimento: se la migrazione
            // 20260901_fatture_doppie non e' ancora passata la colonna non
            // esiste e questa lettura fallisce con 42703. Senza il ripiego il
            // deploy fermerebbe TUTTE le fatture dei pagamenti Nexi, che la
            // chiave la passano sempre. Si prosegue senza: si perde la
            // protezione contro il callback ripetuto, non l'emissione.
            if (erroreChiave && String((erroreChiave as any).code) !== '42703') throw erroreChiave
            if (erroreChiave) {
                console.warn('[Invoice] colonna fattura_dedup_key assente — proseguo senza idempotenza')
            }
            if (giaEmessa) {
                console.log(`[Invoice] ${chiaveIdempotenza} gia' fatturato: ${giaEmessa.numero_fattura}`)
                return {
                    statusCode: 200,
                    body: JSON.stringify({
                        message: `Fattura ${giaEmessa.numero_fattura} gia' emessa per questa operazione.`,
                        invoice: giaEmessa,
                        skipped: true,
                    })
                }
            }
        }

        // For extensions, always create a NEW invoice (not update existing)
        // For regular bookings, update if one already exists
        //
        // 2026-09-01 (fatture in doppio): qui c'era `.single()`. PostgREST
        // considera un errore sia zero righe sia PIU' di una, e l'errore
        // veniva scartato: bastava che la prenotazione avesse gia' DUE righe
        // in `fatture` — il caso normale appena si emette una penale o un
        // danno, che vivono sullo stesso booking_id — perche' `data` tornasse
        // nullo. Il codice concludeva "nessuna fattura esiste" e ne creava
        // un'altra. Ogni chiamata successiva (callback Nexi, cron di
        // riconciliazione, "segna pagato" ripetuto) ne aggiungeva una in piu':
        // i doppioni si moltiplicavano da soli.
        //
        // Ora si leggono TUTTE le righe della prenotazione e si sceglie la
        // fattura principale: si escludono note di credito, penali/danni,
        // fatture di estensione e righe annullate. Tra le rimaste vince quella
        // gia' uscita verso SDI (ha valore fiscale), altrimenti la piu'
        // vecchia — cosi' si aggiorna sempre la stessa riga.
        // 28/09/2026 — ESTENSIONE FATTURATA PER INTERO. Il cliente paga il link
        // dell'estensione e atterra sulla pagina di esito del sito, che ritrova
        // la prenotazione e chiedeva qui la fattura dell'intera prenotazione.
        // La principale DR7-2026-1978 (Audi RS3) era ancora in bozza: e' stata
        // ricostruita sul price_total gia' comprensivo dell'estensione (1.990
        // EUR) e mandata allo SDI un secondo dopo la fattura dell'estensione da
        // 400. I link del gestionale diversi dal pagamento della prenotazione li
        // fattura nexi-payment-callback, con il solo importo del link.
        if (!extensionAmount && !includePenalties && nexiOrderId) {
            const { data: tx } = await supabase
                .from('nexi_transactions')
                .select('metadata')
                .eq('order_id', String(nexiOrderId))
                .order('created_at', { ascending: false })
                .limit(1)
            const scopo = (tx?.[0] as any)?.metadata?.payment_purpose || null
            if (scopo && scopo !== 'booking') {
                console.log(`[Invoice] Ordine ${nexiOrderId} = link "${scopo}" su ${bookingId}: la fattura la emette nexi-payment-callback, salto`)
                return {
                    statusCode: 200,
                    body: JSON.stringify({
                        message: `Pagamento "${scopo}": fattura emessa dal callback Nexi, non quella della prenotazione.`,
                        skipped: true,
                        reason: 'link_non_prenotazione',
                    })
                }
            }
        }

        // 14/10/2026 — FATTURE PARZIALI. Quanto della prenotazione e' gia' in
        // fattura (principale, estensioni, parziali; mai penali/danni, note di
        // credito o annullate). Due regole:
        //  1. una parziale non puo' superare quel che resta da fatturare;
        //  2. se la prenotazione ha gia' delle parziali e nessuna principale,
        //     la "fattura della prenotazione" (segna pagato, callback Nexi,
        //     riconciliazione) diventa il SALDO: solo il residuo, mai di nuovo
        //     l'intero importo.
        let parziale = Number(importoParziale) > 0 ? Math.round(Number(importoParziale) * 100) / 100 : 0
        let etichettaParziale = 'fattura parziale'
        if (!extensionAmount && !includePenalties) {
            const { data: righeBooking, error: erroreRighe } = await supabase
                .from('fatture')
                .select('importo_totale, tipo_fattura, stato')
                .eq('booking_id', bookingId)
            if (erroreRighe) throw erroreRighe
            const valide = (righeBooking || []).filter((r: any) =>
                !isNotaDiCredito(r) && !isPenaleODanno(r) && String(r.stato || '').toLowerCase() !== 'cancelled')
            const giaFatturato = Math.round(valide.reduce((s: number, r: any) => s + (Number(r.importo_totale) || 0), 0) * 100) / 100
            const residuo = Math.round(((Number(booking.price_total) || 0) / 100 - giaFatturato) * 100) / 100
            const ciSonoParziali = valide.some((r: any) => String(r.tipo_fattura || '').toLowerCase() === TIPO_PARZIALE)
            const ciEPrincipale = valide.some(isFatturaPrincipale)
            if (parziale > 0) {
                if (parziale > residuo + 0.01) {
                    return {
                        statusCode: 400,
                        body: JSON.stringify({
                            error: 'Importo oltre il residuo da fatturare',
                            message: residuo > 0
                                ? `Su questa prenotazione restano da fatturare solo € ${residuo.toFixed(2)}.`
                                : 'Questa prenotazione e\' gia\' fatturata per intero.',
                            residuo,
                        })
                    }
                }
                if (residuo - parziale <= 0.01) etichettaParziale = ciSonoParziali ? 'saldo' : 'fattura parziale'
                else etichettaParziale = 'acconto'
            } else if (ciSonoParziali && !ciEPrincipale) {
                if (residuo <= 0.01) {
                    console.log(`[Invoice] ${bookingId} gia' fatturata per intero con fatture parziali — niente da emettere`)
                    return {
                        statusCode: 200,
                        body: JSON.stringify({
                            message: 'Prenotazione gia\' fatturata per intero con fatture parziali.',
                            skipped: true,
                            reason: 'coperta_da_parziali',
                        })
                    }
                }
                console.log(`[Invoice] ${bookingId} ha fatture parziali: emetto il saldo di € ${residuo.toFixed(2)}`)
                parziale = residuo
                etichettaParziale = 'saldo'
            }
        }

        let existingInvoice: any = null
        if (!extensionAmount && !parziale) {
            const COLONNE_FATTURA = 'id, numero_fattura, sdi_status, aruba_invoice_id, tipo_fattura, stato, created_at'
            let { data: righe, error: righeError } = await supabase
                .from('fatture')
                .select(COLONNE_FATTURA)
                .eq('booking_id', bookingId)
                .is('extension_index', null)
                .order('created_at', { ascending: true })

            // `extension_index` e' una colonna storica che potrebbe non essere
            // ancora stata creata su questo database (add_extension_index_to_fatture.sql
            // vive fuori da supabase/migrations). Se manca, il filtro fa fallire
            // la query: senza questo ripiego l'emissione delle fatture si
            // fermerebbe del tutto il giorno del deploy. Nessuna riga l'ha mai
            // valorizzata, quindi rileggere senza il filtro da' lo stesso
            // insieme; a distinguere le estensioni ci pensa `tipo_fattura`.
            if (righeError && String((righeError as any).code) === '42703') {
                console.warn('[Invoice] colonna extension_index assente — rileggo senza il filtro')
                const ripiego = await supabase
                    .from('fatture')
                    .select(COLONNE_FATTURA)
                    .eq('booking_id', bookingId)
                    .order('created_at', { ascending: true })
                righe = ripiego.data
                righeError = ripiego.error
            }

            if (righeError) throw righeError

            const principali = (righe || []).filter(isFatturaPrincipale)
            existingInvoice = principali.find(isUscitaSdi) || principali[0] || null

            if (principali.length > 1) {
                console.warn(
                    `[Invoice] Prenotazione ${bookingId}: ${principali.length} fatture principali gia' presenti ` +
                    `(${principali.map((r: any) => r.numero_fattura).join(', ')}). ` +
                    `Aggiorno ${existingInvoice.numero_fattura} invece di crearne un'altra.`
                )
            }

            // If fattura already exists and was already sent to SDI, return it immediately
            if (existingInvoice && isUscitaSdi(existingInvoice)) {
                console.log(`[Invoice] Fattura ${existingInvoice.numero_fattura} already sent to SDI — returning existing`)
                return {
                    statusCode: 400,
                    body: JSON.stringify({
                        error: 'Fattura già inviata a SDI',
                        invoiceNumber: existingInvoice.numero_fattura,
                        message: `Fattura ${existingInvoice.numero_fattura} già esistente e inviata a SDI.`
                    })
                }
            }
        }

        let invoiceNumber: string

        if (existingInvoice) {
            invoiceNumber = existingInvoice.numero_fattura
        } else {
            // Atomic invoice numbering via DB sequence (prevents race-condition duplicates)
            // Retry loop: if the generated number already exists in DB, get the next one
            const currentYear = new Date().getFullYear()
            for (let attempt = 0; attempt < 5; attempt++) {
                const { data: seqResult, error: seqError } = await supabase.rpc('next_invoice_number', { p_year: currentYear })

                if (seqError || seqResult == null) {
                    console.error('[Invoice] Sequence error:', seqError)
                    throw new Error('Failed to generate invoice number: ' + (seqError?.message || 'sequence returned null'))
                }

                const candidate = `DR7-${currentYear}-${String(seqResult).padStart(4, '0')}`
                const { data: existing } = await supabase.from('fatture').select('id').eq('numero_fattura', candidate).maybeSingle()
                if (!existing) {
                    invoiceNumber = candidate
                    break
                }
                console.warn(`[Invoice] Number ${candidate} already exists, retrying...`)
            }
            if (!invoiceNumber) {
                throw new Error('Failed to generate unique invoice number after 5 attempts')
            }
        }


        // Create invoice items
        const items = []
        let rentalDays = 1

        // When includePenalties is true and main booking is already paid,
        // skip main items (they already have their own fattura) — only include penalties/danni
        const mainAlreadyPaid = booking.payment_status === 'paid' || booking.payment_status === 'completed' || booking.payment_status === 'succeeded'
        const skipMainItems = includePenalties && mainAlreadyPaid

        if (skipMainItems) {
            // Main booking already invoiced — penalties/danni will be added below
        } else if (parziale > 0) {
            // 14/10/2026: fattura parziale = una riga sola, alla stessa aliquota
            // del servizio. L'importo e' LORDO: si scorpora.
            const isServizio = booking.service_type === 'car_wash' || booking.service_type === 'mechanical'
            const rateParziale = voiceVat(
                booking.service_type === 'car_wash' ? 'lavaggio' : booking.service_type === 'mechanical' ? 'meccanica' : 'noleggio',
                dynamicVatRate
            )
            const vatRate = includeIVA ? rateParziale : 0
            const fmtDay = (iso: string) => { try { return new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) } catch { return '' } }
            const cosa = isServizio
                ? `${booking.service_name || (booking.service_type === 'car_wash' ? 'Lavaggio Auto' : 'Intervento Meccanico')}${booking.appointment_date || booking.pickup_date ? ` del ${fmtDay(booking.appointment_date || booking.pickup_date)}` : ''}`
                : `Noleggio ${booking.vehicle_name || ''}${booking.pickup_date && booking.dropoff_date ? ` dal ${fmtDay(booking.pickup_date)} al ${fmtDay(booking.dropoff_date)}` : ''}`
            const netto = vatRate > 0 ? parziale / (1 + vatRate / 100) : parziale
            items.push({
                description: `${cosa.replace(/\s+/g, ' ').trim()} - ${etichettaParziale}`,
                unit_price: netto,
                quantity: 1,
                vat_rate: vatRate,
                total: netto,
            })
        } else if (extensionAmount && extensionAmount > 0) {
            // Extension invoice. 2026-05-30: itemizza AUTOMATICAMENTE quando il
            // pagamento copre piu' voci (es. link "Saldo completo" = estensione
            // data + estensione con cambio auto su prenotazione collegata). Una
            // riga per ogni estensione pending del genitore + una riga per ogni
            // prenotazione FIGLIA collegata (parent_booking_id). Se la somma lorda
            // delle voci coincide con extensionAmount (tolleranza 1 cent) usiamo
            // le righe dettagliate; altrimenti fallback alla riga unica generica.
            const rateEstensione = voiceVat('estensione', dynamicVatRate)
            const vatRate = includeIVA ? rateEstensione : 0
            const vatDivisor = 1 + rateEstensione / 100
            const fmtDay = (iso: string) => { try { return new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) } catch { return '' } }

            const detailLines: { description: string; gross: number }[] = []

            // a) estensioni pending sul genitore (extension_history)
            const parentExts = Array.isArray(bookingDetails.extension_history) ? bookingDetails.extension_history : []
            for (const ext of parentExts) {
                const st = String(ext?.payment_status || '').toLowerCase()
                const amt = Number(ext?.additional_amount) || 0
                if (amt <= 0) continue
                if (st === 'paid' || st === 'completed' || st === 'succeeded') continue
                const carName = ext?.new_vehicle_name || booking.vehicle_name || ''
                const period = ext?.new_dropoff ? ` (fino al ${fmtDay(ext.new_dropoff)})` : ''
                detailLines.push({ description: `Estensione noleggio ${carName}${period}`, gross: amt })
            }

            // b) prenotazioni figlie collegate (estensione con cambio auto)
            try {
                const { data: kids } = await supabase
                    .from('bookings')
                    .select('id, vehicle_name, price_total, pickup_date, dropoff_date')
                    .eq('booking_details->>parent_booking_id', booking.id)
                for (const kid of (kids || [])) {
                    const gross = (Number(kid.price_total) || 0) / 100
                    if (gross <= 0) continue
                    const from = kid.pickup_date ? fmtDay(kid.pickup_date) : ''
                    const to = kid.dropoff_date ? fmtDay(kid.dropoff_date) : ''
                    const period = from && to ? ` (${from} - ${to})` : ''
                    detailLines.push({ description: `Estensione noleggio ${kid.vehicle_name || ''}${period}`, gross })
                }
            } catch (kidErr) {
                console.error('[Invoice] child bookings lookup failed:', kidErr)
            }

            const detailSum = detailLines.reduce((s, l) => s + l.gross, 0)
            const useDetailed = detailLines.length > 0 && Math.abs(detailSum - extensionAmount) < 0.01

            if (useDetailed) {
                for (const l of detailLines) {
                    items.push({
                        description: l.description,
                        unit_price: l.gross / vatDivisor,
                        quantity: 1,
                        vat_rate: vatRate,
                        total: l.gross / vatDivisor,
                    })
                }
            } else {
                // Fallback: riga unica generica per l'intero importo
                const extGross = extensionAmount
                items.push({
                    description: `Estensione noleggio ${booking.vehicle_name || ''} - ${booking.id.substring(0, 8).toUpperCase()}`,
                    unit_price: extGross / vatDivisor,
                    quantity: 1,
                    vat_rate: vatRate,
                    total: extGross / vatDivisor
                })
            }
        } else if (booking.service_type === 'car_wash' || booking.service_type === 'mechanical') {
            // Logic for Services (Car Wash / Mechanical)
            // User confirmed prices INCLUDE IVA (Gross)
            const serviceName = booking.service_name || (booking.service_type === 'car_wash' ? 'Lavaggio Auto' : 'Intervento Meccanico')
            const totalServicePrice = (booking.price_total || 0) / 100

            // Always extract Net Price (the rate comes from Centralina Pro)
            const rateServizio = voiceVat(booking.service_type === 'car_wash' ? 'lavaggio' : 'meccanica', dynamicVatRate)
            const netPrice = totalServicePrice / (1 + rateServizio / 100)
            const vatRate = includeIVA ? rateServizio : 0

            items.push({
                description: `${serviceName} - Data: ${new Date(booking.appointment_date || booking.pickup_date).toLocaleDateString('it-IT')}`,
                unit_price: netPrice,
                quantity: 1,
                vat_rate: vatRate,
                total: netPrice // Line item logic downstream calculates total based on rate? No, mapped manually below.
                // Wait, the 'total' field in items array is usually (unit * qty). 
                // But generatesInvoiceHTML uses unit_price * quantity.
                // The 'total' property here in the object pushed to 'items' is used for subtotal calculation loop below?
                // Let's check lines 335+ "items.forEach..."
                // It uses "item.unit_price * item.quantity". So keys in object matter.
                // We should push the NET total into 'total' property? No, code doesn't use it.
            })
        } else {
            // Logic for Rentals (Default)
            // Parse booking dates
            const pickupDate = new Date(booking.pickup_date)
            const dropoffDate = new Date(booking.dropoff_date)
            // Allinea i giorni fatturati a quelli mostrati al cliente sul
            // sito (calendar diff + grace late-return da Centralina Pro).
            rentalDays = await computeRentalBillingDays(pickupDate, dropoffDate, supabase)
            if (rentalDays < 1) rentalDays = 1

            // Parse prices (assuming stored as cents)
            const priceTotal = (booking.price_total || 0) / 100
            const insuranceTotal = (bookingDetails.insurancePrice || 0) * rentalDays
            // Note: km_overage_fee is the per-km RATE (e.g. €1.80/km) for the contract,
            // NOT an actual charged penalty. Do not include it as a fattura line item.

            // Calculate Net Prices for components based on IVA inclusion.
            // Il veicolo usa la tipologia "noleggio", l'assicurazione "servizi":
            // sono due righe di fattura diverse e possono avere aliquote diverse.
            const rateNoleggio = voiceVat('noleggio', dynamicVatRate)
            const rateServizi = voiceVat('servizi', dynamicVatRate)
            const vatRate = includeIVA ? rateNoleggio : 0
            // Always divide by (1 + IVA%) because prices are Gross (IVA Included).
            // Aliquota IVA letta da Centralina Pro > Fiscale.
            const vatDivisor = 1 + rateNoleggio / 100
            const vatDivisorServizi = 1 + rateServizi / 100

            const insurancePriceGross = insuranceTotal

            // Subtract insurance from total to get vehicle portion
            let rentalGross = priceTotal - insurancePriceGross
            if (rentalGross < 0) rentalGross = 0 // Safety check

            // 1. Vehicle Rental Item — i Tour Aria/Mare NON sono "giorni": è 1 tour a N posti.
            // 02/12/2026: anche il tour Terra con autista e' "Tour", non giorni di noleggio.
            const isTourInv = isPrenotazioneTour(booking)
            const seatCountInv = bookingDetails.seat_count || (Array.isArray(bookingDetails.passengers) ? bookingDetails.passengers.length : 1)
            const rentalDesc = isTourInv
                ? `Tour ${booking.vehicle_name} - ${seatCountInv} posto/i`
                : `Noleggio ${booking.vehicle_name} - ${rentalDays} giorni`
            items.push({
                description: rentalDesc,
                unit_price: rentalGross / vatDivisor, // Net Price
                quantity: 1,
                vat_rate: vatRate,
                total: (rentalGross / vatDivisor)
            })

            // 2. Insurance Item
            if (bookingDetails.insurance) {
                const insuranceName = bookingDetails.insurance.replace(/_/g, ' ')
                items.push({
                    description: `Assicurazione ${insuranceName} - ${rentalDays} giorni`,
                    unit_price: insurancePriceGross / vatDivisorServizi,
                    quantity: 1,
                    vat_rate: includeIVA ? rateServizi : 0,
                    total: (insurancePriceGross / vatDivisorServizi)
                })
            }
        }

        // Include pending penalties and danni as line items (for "Segna Pagato Tutto")
        if (includePenalties) {
            // Le estensioni dentro questo blocco seguono la tipologia "estensione".
            const rateEstPending = voiceVat('estensione', dynamicVatRate)
            const vatRate = includeIVA ? rateEstPending : 0
            const vatDivisor = 1 + rateEstPending / 100
            // roadmap #33: aliquota configurabile per tipologia. Default 0,
            // che e' il comportamento storico di danni e penali.
            const vatPenali = includeIVA ? voiceVat('penali', 0) : 0
            const vatDanni = includeIVA ? voiceVat('danni', 0) : 0

            // 2026-07-20: con aliquota 0 l'importo tipizzato e' gia' quello da
            // fatturare, quindi niente divisione.
            // 2026-08-13: se la direzione porta la tipologia sopra lo 0, l'importo
            // resta LORDO (gli euro digitati in gestionale sono sempre IVA inclusa):
            // va scorporato, altrimenti mettere Danni al 22% gonfierebbe la
            // fattura del 22% invece di scomporla.
            const netDa = (gross: number, rate: number) => rate > 0 ? gross / (1 + rate / 100) : gross
            // Only include PENDING items (not already-paid ones that have their own fattura)
            const penalties = bookingDetails.penalties || []
            penalties.forEach((p: any) => {
                if (p.paymentStatus === 'pending') {
                    const gross = (p.total || (p.amount || 0) * (p.quantity || 1))
                    if (gross > 0) {
                        items.push({
                            description: `Penale: ${p.label || 'Penale'}`,
                            unit_price: netDa(gross, vatPenali),
                            quantity: 1,
                            vat_rate: vatPenali,
                            total: netDa(gross, vatPenali)
                        })
                    }
                }
            })

            const danni = bookingDetails.danni || []
            danni.forEach((d: any) => {
                if (d.paymentStatus === 'pending') {
                    const gross = (d.total || (d.amount || 0) * (d.quantity || 1))
                    if (gross > 0) {
                        items.push({
                            description: `Danno: ${d.label || 'Danno'}`,
                            unit_price: netDa(gross, vatDanni),
                            quantity: 1,
                            vat_rate: vatDanni,
                            total: netDa(gross, vatDanni)
                        })
                    }
                }
            })

            // Only include PENDING extension amounts
            const extensions = bookingDetails.extension_history || []
            extensions.forEach((ext: any) => {
                if (ext.payment_status === 'pending' && ext.additional_amount) {
                    const extGross = ext.additional_amount
                    items.push({
                        description: `Estensione noleggio ${booking.vehicle_name || ''}`,
                        unit_price: extGross / vatDivisor,
                        quantity: 1,
                        vat_rate: vatRate,
                        total: extGross / vatDivisor
                    })
                }
            })
        }

        // Include extensions as line items in the same fattura (all extensions, already marked paid)
        if (includeExtensions && !parziale) {
            const extensions = bookingDetails.extension_history || []
            const rateEstensioni = voiceVat('estensione', dynamicVatRate)
            const vatRate = includeIVA ? rateEstensioni : 0
            const vatDivisor = 1 + rateEstensioni / 100
            extensions.forEach((ext: any) => {
                const extTotal = ext.additional_amount || 0
                if (extTotal > 0) {
                    let days = ext.additional_days
                    if (!days && ext.previous_dropoff && ext.new_dropoff) {
                        const prev = new Date(ext.previous_dropoff)
                        const next = new Date(ext.new_dropoff)
                        days = Math.round((next.getTime() - prev.getTime()) / (1000 * 60 * 60 * 24))
                    }
                    items.push({
                        description: `Estensione +${days || '?'}gg ${booking.vehicle_name || ''} - ${booking.id.substring(0, 8).toUpperCase()}`,
                        unit_price: extTotal / vatDivisor,
                        quantity: 1,
                        vat_rate: vatRate,
                        total: extTotal / vatDivisor
                    })
                }
            })
        }

        // Calculate totals
        let subtotal = 0
        let vatAmount = 0
        let exemptAmount = 0
        let lordoImponibile = 0

        items.forEach(item => {
            const itemTotal = item.unit_price * item.quantity
            if (item.vat_rate === 0) {
                exemptAmount += itemTotal
            } else {
                subtotal += itemTotal
                lordoImponibile += itemTotal * (1 + item.vat_rate / 100)
            }
        })

        // 01/10/2026: IVA = totale - imponibile, mai imponibile x aliquota.
        // Gli importi del gestionale sono LORDI: arrotondando imponibile e IVA
        // ciascuno per conto suo la somma poteva differire di un centesimo
        // dal pagato. Si arrotonda il lordo e l'imponibile, l'IVA e' la
        // differenza (stessa regola delle altre fatture di questo file).
        const centesimi = (n: number) => Math.round(n * 100) / 100
        subtotal = centesimi(subtotal)
        exemptAmount = centesimi(exemptAmount)
        vatAmount = centesimi(centesimi(lordoImponibile) - subtotal)

        const total = subtotal + vatAmount + exemptAmount

        // Skip fattura if total is 0
        if (total <= 0) {
            console.log('[Invoice] Total is €0 — skipping fattura generation')
            return {
                statusCode: 200,
                body: JSON.stringify({ message: 'Importo totale €0 — fattura non generata', skipped: true })
            }
        }

        // Create invoice
        const italyDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
        // 17/09/2026 — LAVAGGIO CON DUE FATTURE (DR7-2026-2035/2036). Il
        // callback Nexi e il "segna pagato" arrivano a volte nello stesso
        // istante senza chiave: entrambi leggono "nessuna fattura" e
        // inseriscono. L'indice sulla fattura principale per prenotazione non
        // esiste in produzione (la migrazione 20260901 lo salta finche' ci sono
        // vecchi doppioni gia' trasmessi), quindi la seconda passava. La
        // fattura principale nuova porta sempre la chiave della prenotazione:
        // l'indice unico su fattura_dedup_key, che c'e', respinge la gemella e
        // il ramo 23505 qui sotto la riaggancia alla prima.
        // Solo sull'inserimento: un aggiornamento puo' toccare una riga di una
        // prenotazione che ha gia' doppioni, e la chiave collidere.
        const chiaveInserimento = existingInvoice
            ? chiaveIdempotenza
            : ((extensionAmount || parziale) ? chiaveIdempotenza : `principale:${bookingId}`)
        // Una principale annullata (nota di credito, riemissione) non conta piu'
        // come principale: libera la chiave, o la nuova verrebbe respinta.
        if (!existingInvoice && !extensionAmount && !parziale) {
            await supabase
                .from('fatture')
                .update({ fattura_dedup_key: null })
                .eq('fattura_dedup_key', chiaveInserimento)
                .eq('stato', 'cancelled')
        }

        const invoiceData = {
            numero_fattura: invoiceNumber,
            data_emissione: italyDate,
            // 01/10/2026: centesimi. La somma delle righe in virgola mobile
            // finiva in colonna come 865.6200000000001 e la nota di credito la
            // ricopiava tale e quale.
            importo_totale: Math.round(total * 100) / 100,
            stato: includePenalties ? 'paid' :
                (booking.payment_status === 'paid' || booking.payment_status === 'completed' || booking.payment_status === 'succeeded') ? 'paid' :
                booking.payment_status === 'pending' ? 'pending' : 'unpaid',
            // Customer name: per aziende/PA usa SEMPRE ragione sociale (non
            // il nome del driver che ha fatto la prenotazione). Per persone
            // fisiche usa nome+cognome / fullName / booking.customer_name.
            // Bug storico: la fattura usciva intestata al DRIVER invece che
            // all'AZIENDA quando una srl prenotava con un dipendente come
            // driver.
            customer_name: (
                fatturaAzienda
                    ? fatturaRichiesta.ragione_sociale
                    : (customerData?.tipo_cliente === 'azienda' || customerData?.tipo_cliente === 'pubblica_amministrazione')
                    ? (customerData?.ragione_sociale || customerData?.denominazione || booking.customer_name || 'Cliente')
                    : (booking.customer_name || booking.booking_details?.customer?.fullName || customerData?.fullName || bookingCustomer.fullName || (customerData?.nome ? `${customerData.nome} ${customerData.cognome || ''}`.trim() : null) || customerData?.ragione_sociale || customerData?.denominazione || 'Cliente')
            ),
            customer_address: fullAddress || '',
            customer_phone: customerData?.telefono || customerData?.phone || bookingCustomer.phone || resolvedPhone || '',
            customer_email: customerData?.email || bookingCustomer.email || resolvedEmail || '',
            customer_tax_code: taxCode,
            customer_vat: vatNumber,
            // SDI/PEC scritti dal cliente al checkout: senza questi la fattura
            // all'azienda partirebbe al codice generico 0000000.
            ...(fatturaAzienda && fatturaRichiesta.sdi ? { customer_sdi_code: String(fatturaRichiesta.sdi).toUpperCase().trim() } : {}),
            ...(fatturaAzienda && fatturaRichiesta.pec ? { customer_pec: String(fatturaRichiesta.pec).trim() } : {}),
            booking_id: bookingId,
            items,
            subtotal,
            vat_amount: vatAmount,
            exempt_amount: exemptAmount,
            sdi_status: 'draft',
            updated_at: new Date().toISOString(),
            ...(chiaveInserimento ? { fattura_dedup_key: chiaveInserimento } : {}),
            // 2026-09-01: la fattura di estensione dice di esserlo. Prima era
            // indistinguibile dalla fattura principale (`extension_index` non
            // l'ha mai scritto nessuno), quindi una prenotazione con una
            // estensione sembrava averne due di principali: e' meta' del motivo
            // per cui nascevano i doppioni, e senza questo tipo l'indice unico
            // rifiuterebbe le estensioni legittime.
            ...(extensionAmount ? { tipo_fattura: TIPO_ESTENSIONE } : {}),
            ...(!extensionAmount && parziale ? { tipo_fattura: TIPO_PARZIALE } : {}),
        }

        let { data: invoice, error: insertError } = existingInvoice
            ? await supabase
                .from('fatture')
                .update(invoiceData)
                .eq('id', existingInvoice.id)
                .select()
                .single()
            : await supabase
                .from('fatture')
                .insert([invoiceData])
                .select()
                .single()

        // Stesso ripiego della lettura: se la migrazione 20260901_fatture_doppie
        // non e' ancora passata su questo database la colonna non esiste e
        // l'inserimento fallisce. Si riprova senza la chiave — si perde la
        // protezione contro il callback ripetuto, non l'emissione della fattura.
        if (insertError && String((insertError as any).code) === '42703' && chiaveInserimento) {
            console.warn('[Invoice] colonna fattura_dedup_key assente — reinserisco senza chiave di idempotenza')
            const senzaChiave = { ...(invoiceData as any) }
            delete senzaChiave.fattura_dedup_key
            const ritentativo = existingInvoice
                ? await supabase.from('fatture').update(senzaChiave).eq('id', existingInvoice.id).select().single()
                : await supabase.from('fatture').insert([senzaChiave]).select().single()
            invoice = ritentativo.data
            insertError = ritentativo.error
        }

        // 2026-09-01: rete di sicurezza contro le chiamate in parallelo. Sulla
        // stessa prenotazione arrivano fino a tre richieste insieme (callback
        // Nexi, "segna pagato" dell'operatore, cron di riconciliazione): tutte
        // leggono "nessuna fattura" nello stesso istante e tutte inseriscono.
        // L'indice unico a database (migrazione 20260901_fatture_doppie) fa
        // fallire le seconde con 23505: qui si rilegge la riga vincente e la si
        // aggiorna, invece di restituire un errore all'operatore.
        // 22/10/2026: una PARZIALE o un'ESTENSIONE non sono la principale: se
        // l'indice le respinge e' perche' sul database manca la migrazione
        // 20261014_fatture_non_pagate_e_parziali (l'indice vecchio contava anche
        // le parziali). Prima si rispondeva "fattura gia' in emissione" citando
        // la principale (Balducci, DR7-2026-2073): messaggio falso, operatore bloccato.
        if (insertError && (insertError as any).code === '23505' && !existingInvoice && (extensionAmount || parziale)) {
            console.error(`[Invoice] ${parziale ? 'Parziale' : 'Estensione'} respinta dall'indice della principale per ${bookingId}:`, insertError)
            return {
                statusCode: 409,
                body: JSON.stringify({
                    error: 'Fattura respinta dal database',
                    message: `Il database non accetta una seconda fattura (${parziale ? 'parziale' : 'estensione'}) su questa prenotazione: va applicata la migrazione 20261014_fatture_non_pagate_e_parziali.`,
                })
            }
        }
        if (insertError && (insertError as any).code === '23505' && !existingInvoice) {
            console.warn(`[Invoice] Inserimento in conflitto per ${bookingId} — riprendo la fattura gia' creata`)
            let vincente: any = null
            if (chiaveInserimento) {
                const { data: perChiave } = await supabase
                    .from('fatture')
                    .select('id, numero_fattura')
                    .eq('fattura_dedup_key', chiaveInserimento)
                    .maybeSingle()
                vincente = perChiave || null
            }
            if (!vincente) {
                const { data: righe } = await supabase
                    .from('fatture')
                    .select('id, numero_fattura, sdi_status, aruba_invoice_id, tipo_fattura, stato, created_at')
                    .eq('booking_id', bookingId)
                    .is('extension_index', null)
                    .order('created_at', { ascending: true })
                vincente = (righe || []).filter(isFatturaPrincipale)[0] || null
            }
            if (vincente) {
                // 17/09/2026: l'altra chiamata sta gia' portando questa fattura
                // allo SDI e al cliente. Riscriverla qui la riportava a 'draft'
                // mentre partiva, e proseguire la ricaricava su Aruba e la
                // rimandava su WhatsApp. Ci si ferma e si restituisce quella.
                return {
                    statusCode: 200,
                    body: JSON.stringify({
                        message: `Fattura ${vincente.numero_fattura} gia' in emissione per questa prenotazione.`,
                        invoice: vincente,
                        skipped: true,
                    })
                }
            }
        }

        if (insertError) {
            throw insertError
        }

        // Auto-send to SDI via Aruba if the customer can be identified at all
        // (skip for test vehicles).
        // 2026-08-17: il gate guardava SOLO il codice fiscale. Un'azienda con
        // la sola P.IVA — cioe' il caso normale — restava in 'draft' e non
        // partiva mai verso SDI, in silenzio. L'XML sa gia' identificare il
        // cessionario con IdFiscaleIVA quando la P.IVA c'e'.
        if (isTestVehicle) {
            console.log('[Invoice] Test vehicle — skipping SDI, will send PDF via WhatsApp only')
        } else if (invoice.customer_tax_code || invoice.customer_vat) {
            try {
                // 01/10/2026: "c'e' un CF" non basta piu'. generateFatturaXML
                // controlla CF (carattere di controllo, omocodia) o P.IVA
                // (checksum) PRIMA di produrre l'XML e solleva un errore in
                // italiano: si finisce nel catch qui sotto, la fattura resta
                // 'draft' col motivo in sdi_response.auto_send_error e ad
                // Aruba non parte niente (DR7-2026-2102 era partita col CF
                // LRASFN01E25Z138I, controllo giusto J, ed e' stata scartata).
                const xmlContent = generateFatturaXML(invoice as any)
                const filename = generateInvoiceFilename(invoice as any)
                const arubaResult = await uploadInvoiceToAruba(xmlContent, filename)

                await supabase.from('fatture').update({
                    sdi_status: 'sending',
                    aruba_invoice_id: arubaResult.id,
                    xml_filename: filename,
                    aruba_upload_filename: arubaResult.filename,
                    sdi_sent_at: new Date().toISOString()
                }).eq('id', invoice.id)

                console.log('[Invoice] Auto-sent to SDI via Aruba:', arubaResult.id)
            } catch (sdiError: any) {
                console.error('[Invoice] Auto-SDI failed (invoice still saved as draft):', sdiError.message)
                // Invoice is saved, SDI send failed — user can retry via "Invia SDI" button.
                // 2026-08-17: il motivo finisce anche sulla riga. Prima restava
                // solo nei log delle function e la fattura sembrava una bozza
                // qualunque; ora si legge perche' non e' partita (tipico:
                // indirizzo cliente non interpretabile).
                // sdi_status resta 'draft' di proposito: 'error' farebbe
                // assegnare un NUOVO numero al reinvio (send-invoice-to-sdi),
                // e questa fattura non e' mai uscita.
                await supabase.from('fatture').update({
                    sdi_response: { auto_send_error: String(sdiError?.message || sdiError), at: new Date().toISOString() }
                }).eq('id', invoice.id)
            }
        } else {
            console.log('[Invoice] No tax code — saved as draft. Ready for manual Aruba upload.')
        }

        // --- Generate PDF, upload to storage, send via WhatsApp ---
        let pdfUrl: string | null = null
        try {
            const pdfBytes = await generateInvoicePDF(invoice as any)
            // 26/09/2026 — percorso passato da percorsoStorage: un nome con accenti o spazi
            // faceva rifiutare il file allo storage (incidente firma "Huracán").
            const pdfFileName = percorsoStorage(`fattura_${invoice.numero_fattura.replace(/\//g, '-')}_${Date.now()}.pdf`)

            const { error: uploadError } = await supabase.storage
                .from('invoices')
                .upload(pdfFileName, pdfBytes, { contentType: 'application/pdf', upsert: true })

            if (uploadError) {
                console.error('[Invoice] PDF storage upload failed:', uploadError.message)
            } else {
                const { data: { publicUrl } } = supabase.storage
                    .from('invoices')
                    .getPublicUrl(pdfFileName)

                pdfUrl = publicUrl
                console.log('[Invoice] PDF uploaded to storage:', pdfUrl)

                // Save pdf_url to fatture record
                await supabase.from('fatture').update({ pdf_url: pdfUrl }).eq('id', invoice.id)

                // Send PDF via WhatsApp to customer
                const customerPhone = invoice.customer_phone || resolvedPhone || ''
                // Una sola volta per fattura, chiunque sia il chiamante.
                // Interruttore System Control: WhatsApp spento = fattura creata, PDF non inviato.
                // Il controllo sta PRIMA della prenotazione dell'invio, cosi' resta inviabile dopo.
                const fermaWa = await funzioneFerma('invio_whatsapp')
                if (fermaWa) console.warn('[generate-invoice-from-booking] invio saltato: ' + fermaWa)
                const puoInviare = customerPhone && GREEN_API_INSTANCE_ID && GREEN_API_TOKEN && !fermaWa
                    ? await riservaInvioWhatsappFattura(invoice.id)
                    : false
                if (puoInviare) {
                    try {
                        // Normalize phone: strip +, spaces, dashes, parens → remove leading 00 → if 10 digits prepend 39
                        let cleanPhone = customerPhone.replace(/\D/g, '')
                        if (cleanPhone.startsWith('00')) cleanPhone = cleanPhone.substring(2)
                        if (cleanPhone.length === 10) cleanPhone = '39' + cleanPhone

                        const greenApiUrl = `https://api.greenapi.com/waInstance${GREEN_API_INSTANCE_ID}/sendFileByUrl/${GREEN_API_TOKEN}`
                        const caption = await nellaLinguaDelTelefono(cleanPhone, (await renderTemplate('invoice_pdf_whatsapp', { numero_fattura: invoice.numero_fattura })) ?? '')
                        let waEsito: EsitoGreenApi
                        try {
                            const waResponse = await fetch(greenApiUrl, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    chatId: `${cleanPhone}@c.us`,
                                    urlFile: pdfUrl,
                                    fileName: `Fattura_${invoice.numero_fattura}.pdf`,
                                    caption
                                })
                            })
                            waEsito = classificaRispostaGreenApi(waResponse.status, leggiCorpo(await waResponse.text()))
                        } catch (fetchErr: unknown) {
                            waEsito = classificaEccezioneGreenApi(fetchErr)
                        }
                        await registraLogPdfFattura(invoice, cleanPhone, caption, waEsito)

                        if (waEsito.tipo === 'inviato') {
                            console.log('[Invoice] Fattura PDF sent via WhatsApp:', waEsito.idMessage)
                        } else {
                            console.error('[Invoice] WhatsApp send failed:', waEsito.motivo)
                            await rilasciaInvioWhatsappFattura(invoice.id)
                        }
                    } catch (waErr: any) {
                        // Senza il rilascio la fattura resterebbe marcata come
                        // inviata e nessuna chiamata successiva la manderebbe.
                        console.error('[Invoice] WhatsApp send error:', waErr?.message)
                        await rilasciaInvioWhatsappFattura(invoice.id)
                    }
                } else {
                    if (!customerPhone) console.log('[Invoice] No customer phone — skipping WhatsApp PDF send')
                    if (!GREEN_API_INSTANCE_ID || !GREEN_API_TOKEN) console.log('[Invoice] Green API not configured — skipping WhatsApp PDF send')
                }
            }
        } catch (pdfError: any) {
            console.error('[Invoice] PDF generation/send failed (invoice still saved):', pdfError.message)
        }

        return {
            statusCode: 200,
            body: JSON.stringify({
                success: true,
                invoice: invoice,
                pdfUrl,
                message: 'Invoice generated successfully'
            })
        }
    } catch (error: any) {
        console.error('Error generating invoice:', error)
        console.error('Error details:', {
            message: error.message,
            code: error.code,
            details: error.details,
            hint: error.hint
        })
        return {
            statusCode: 500,
            body: JSON.stringify({
                error: 'Failed to generate invoice',
                message: error.message,
                details: error.details || 'No additional details',
                hint: error.hint || 'Check Netlify function logs for more info'
            })
        }
    }
}

// Address parsing moved to xml-utils.ts

// ── Wallet recharge fattura ──────────────────────────────────────────────
// Separate code path from the booking flow. Called server-to-server from the
// website's nexi-callback after a successful wallet top-up payment. Validates
// the purchase by uuid + payment_status, idempotent via the 'booking_id'-less
// row match on notes, creates a fattura with a single "Ricarica Credit Wallet"
// line item, then attempts the SDI send.
async function handleWalletPurchaseFattura(
    purchaseId: string,
    purchaseData: Record<string, any> | null | undefined,
    includeIVA: boolean,
): Promise<{ statusCode: number; body: string }> {
    try {
        // Aliquota IVA dinamica da Centralina Pro (Fiscale > Aliquota IVA)
        const dynamicVatRate = await loadVatRate()
        // 1. Validate purchase + succeeded status
        const { data: purchase, error: purchErr } = await supabase
            .from('credit_wallet_purchases')
            .select('*')
            .eq('id', purchaseId)
            .single()

        if (purchErr || !purchase) {
            return {
                statusCode: 404,
                body: JSON.stringify({ error: 'Wallet purchase not found', purchaseId })
            }
        }
        // Accetta tutti i valori "pagato" usati nel sistema: book_with_credits e i
        // webhook scrivono 'succeeded', ma le ricariche wallet via card possono
        // restare 'paid'/'completed'. Rifiutare solo 'succeeded' bloccava la
        // fattura di ricariche realmente pagate (es. Runchina, status 'paid').
        const PAID_STATUSES = ['succeeded', 'completed', 'paid']
        if (!PAID_STATUSES.includes(String(purchase.payment_status || '').toLowerCase())) {
            return {
                statusCode: 400,
                body: JSON.stringify({ error: `Purchase not paid (status: ${purchase.payment_status})` })
            }
        }

        // 2. Look up customer (fiscal data) — try id, user_id in customers_extended.
        // Moved ABOVE the idempotency check so we can backfill PDF+WhatsApp on an
        // existing fattura that was created before PDF/WhatsApp was wired up.
        const userId = purchase.user_id
        let customerData: any = null
        if (userId) {
            const { data: byId } = await supabase
                .from('customers_extended')
                .select('*')
                .eq('id', userId)
                .maybeSingle()
            customerData = byId
            if (!customerData) {
                const { data: byUserId } = await supabase
                    .from('customers_extended')
                    .select('*')
                    .eq('user_id', userId)
                    .maybeSingle()
                customerData = byUserId
            }
        }

        // 3. Idempotency: if a fattura already exists for this purchase, skip
        // re-creating it — but backfill PDF + WhatsApp when they are missing.
        const notesMarker = `wallet_purchase:${purchaseId}`
        const { data: existingFattura } = await supabase
            .from('fatture')
            .select('*')
            .eq('note', notesMarker)
            .maybeSingle()
        if (existingFattura) {
            console.log(`[Wallet Fattura] Already generated for ${purchaseId}: ${existingFattura.numero_fattura}`)

            if (!existingFattura.pdf_url) {
                console.log('[Wallet Fattura] Existing fattura has no PDF — backfilling PDF + WhatsApp now')
                const backfilledUrl = await sendWalletFatturaPdfAndWhatsApp(existingFattura, customerData)
                return {
                    statusCode: 200,
                    body: JSON.stringify({
                        message: 'Fattura already existed — PDF and WhatsApp backfilled',
                        invoice: { ...existingFattura, pdf_url: backfilledUrl },
                        backfilled: true
                    })
                }
            }

            return {
                statusCode: 200,
                body: JSON.stringify({ message: 'Fattura already exists', invoice: existingFattura, skipped: true })
            }
        }

        // 4. Amount — customer paid `recharge_amount` on card (GROSS, IVA included).
        // `received_amount` is the credited total (recharge + package bonus) and is
        // NOT what the customer paid, so it must not be used for the invoice.
        const paidAmount = Number(
            purchase.recharge_amount
            ?? purchaseData?.amount
            ?? purchaseData?.rechargeAmount
            ?? 0
        )
        if (!(paidAmount > 0)) {
            return {
                statusCode: 400,
                body: JSON.stringify({ error: 'Invalid purchase amount (0 or missing)' })
            }
        }

        // Admin-typed amounts in this project are GROSS (IVA included) per memory
        const vatRate = includeIVA ? dynamicVatRate : 0
        const vatDivisor = includeIVA ? 1 + dynamicVatRate / 100 : 1
        const netUnit = Number((paidAmount / vatDivisor).toFixed(2))
        const packageName = purchase.package_name || purchaseData?.packageName || 'Ricarica'
        const bonusPct = Number(purchase.bonus_percentage ?? purchaseData?.bonusPercentage ?? 0)
        const receivedAmount = Number(purchase.received_amount ?? purchaseData?.receivedAmount ?? paidAmount)

        // NB: niente "→" o altri simboli fuori WinAnsi nella descrizione: il
        // font del PDF (Helvetica) non li codifica e generateInvoicePDF lancia
        // un errore -> niente PDF/WhatsApp. Usiamo "->".
        const descr = bonusPct > 0
            ? `Ricarica Credit Wallet - ${packageName} (bonus ${bonusPct}% -> €${receivedAmount.toFixed(2)} accreditati)`
            : `Ricarica Credit Wallet - ${packageName}`

        const items = [{
            description: descr,
            unit_price: netUnit,
            quantity: 1,
            vat_rate: vatRate,
            total: netUnit,
        }]
        const subtotal = netUnit
        // GROSS-inclusive: total MUST equal paidAmount exactly. Computing VAT
        // as `gross - net` absorbs the GROSS→NET rounding error (1 cent) into
        // the VAT field instead of the total, so the customer's €2000 stays €2000.
        const total = paidAmount
        const vatAmount = Number((total - subtotal).toFixed(2))
        const exemptAmount = 0

        // 5. Generate unique invoice number (atomic RPC + retry loop, like booking flow)
        const currentYear = new Date().getFullYear()
        let invoiceNumber = ''
        for (let attempt = 0; attempt < 5; attempt++) {
            const { data: seqResult, error: seqError } = await supabase.rpc('next_invoice_number', { p_year: currentYear })
            if (seqError || seqResult == null) {
                console.error('[Wallet Fattura] Sequence error:', seqError)
                return { statusCode: 500, body: JSON.stringify({ error: 'Failed to generate invoice number' }) }
            }
            const candidate = `DR7-${currentYear}-${String(seqResult).padStart(4, '0')}`
            const { data: exist } = await supabase.from('fatture').select('id').eq('numero_fattura', candidate).maybeSingle()
            if (!exist) { invoiceNumber = candidate; break }
        }
        if (!invoiceNumber) {
            return { statusCode: 500, body: JSON.stringify({ error: 'Failed to generate unique invoice number' }) }
        }

        // 6. Build customer address block. Fallback ai dati raccolti sulla
        // ricarica (purchase.customer_*) quando il profilo customers_extended
        // non li ha — così la fattura della ricarica ha SEMPRE CF + indirizzo.
        const cfStreet = customerData?.indirizzo || purchase.customer_indirizzo || ''
        const cfNum = customerData?.numero_civico || purchase.customer_numero_civico || ''
        const cfZip = customerData?.codice_postale || customerData?.cap || purchase.customer_cap || ''
        const cfCity = customerData?.citta || customerData?.citta_residenza || purchase.customer_citta || ''
        const cfProv = customerData?.provincia || customerData?.provincia_residenza || purchase.customer_provincia || ''
        // 2026-08-28: prima era `[via, cap, citta, prov].filter(Boolean).join(' ')`.
        // Su un cliente con la sola provincia compilata usciva la stringa "CA",
        // che sembra un indirizzo ma non lo e': la fattura della ricarica
        // restava bloccata con "il CAP non ricavabile da CA". Ora la
        // composizione e' quella unica (senza via non si scrive niente).
        const fullAddress = componiIndirizzo({
            via: cfStreet,
            civico: cfNum,
            cap: cfZip,
            citta: cfCity,
            provincia: cfProv,
        })

        // Per aziende/PA: usa ragione sociale, NON nome del rappresentante.
        // Per persone fisiche: nome + cognome.
        const isAziendaCustomer = customerData?.tipo_cliente === 'azienda' || customerData?.tipo_cliente === 'pubblica_amministrazione'
        const customerName = isAziendaCustomer
            ? (customerData?.ragione_sociale || customerData?.denominazione || customerData?.fullName || purchase.customer_name || 'Cliente')
            : (customerData?.nome
                ? `${customerData.nome} ${customerData.cognome || ''}`.trim()
                : (customerData?.ragione_sociale || customerData?.denominazione || customerData?.fullName || purchase.customer_name || 'Cliente'))

        const italyDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
        const invoiceData: Record<string, any> = {
            numero_fattura: invoiceNumber,
            data_emissione: italyDate,
            importo_totale: total,
            stato: 'paid',
            customer_name: customerName,
            customer_address: fullAddress,
            customer_phone: customerData?.telefono || customerData?.phone || purchase.customer_phone || '',
            customer_email: customerData?.email || purchase.customer_email || '',
            customer_tax_code: customerData?.codice_fiscale || purchase.customer_codice_fiscale || '',
            customer_vat: customerData?.partita_iva || '',
            booking_id: null,
            items,
            subtotal,
            vat_amount: vatAmount,
            exempt_amount: exemptAmount,
            sdi_status: 'draft',
            note: notesMarker,
            // 17/09/2026: stessa chiave della nota, unica a database — due
            // callback insieme non emettono piu' due fatture.
            fattura_dedup_key: notesMarker,
            updated_at: new Date().toISOString(),
        }

        const { data: invoice, error: insertError } = await supabase
            .from('fatture')
            .insert([invoiceData])
            .select()
            .single()

        if (insertError && (insertError as any).code === '23505') {
            console.warn(`[Wallet Fattura] ${notesMarker} gia' in emissione da un'altra chiamata`)
            return { statusCode: 200, body: JSON.stringify({ message: 'Fattura already exists', skipped: true }) }
        }
        if (insertError || !invoice) {
            console.error('[Wallet Fattura] Insert failed:', insertError)
            return {
                statusCode: 500,
                body: JSON.stringify({ error: 'Failed to insert fattura', details: insertError?.message })
            }
        }

        // 6b. Generate PDF + send WhatsApp (non-blocking — fattura stays saved
        // even if these fail; can be retried by hitting the endpoint again).
        const walletPdfUrl = await sendWalletFatturaPdfAndWhatsApp(invoice as any, customerData)

        // 7. Attempt SDI send (best-effort — fattura stays as draft if it fails)
        // 2026-08-17: come sopra — P.IVA da sola basta a identificare il cliente.
        if (invoice.customer_tax_code || invoice.customer_vat) {
            try {
                const xmlContent = generateFatturaXML(invoice as any)
                const filename = generateInvoiceFilename(invoice as any)
                const arubaResult = await uploadInvoiceToAruba(xmlContent, filename)
                await supabase.from('fatture').update({
                    sdi_status: 'sending',
                    aruba_invoice_id: arubaResult.id,
                    xml_filename: filename,
                    aruba_upload_filename: arubaResult.filename,
                    sdi_sent_at: new Date().toISOString(),
                }).eq('id', invoice.id)
                console.log('[Wallet Fattura] Sent to SDI:', arubaResult.id)
            } catch (sdiErr: any) {
                console.error('[Wallet Fattura] SDI send failed (fattura saved as draft):', sdiErr?.message)
                // 2026-08-17: motivo leggibile sulla riga, come sopra.
                await supabase.from('fatture').update({
                    sdi_response: { auto_send_error: String(sdiErr?.message || sdiErr), at: new Date().toISOString() }
                }).eq('id', invoice.id)
            }
        } else {
            console.log('[Wallet Fattura] No customer tax code — skipping SDI')
        }

        return {
            statusCode: 200,
            body: JSON.stringify({ success: true, invoice, pdfUrl: walletPdfUrl, message: 'Wallet purchase fattura generated' })
        }
    } catch (error: any) {
        console.error('[Wallet Fattura] Unexpected error:', error)
        return {
            statusCode: 500,
            body: JSON.stringify({ error: error.message || 'Unexpected error', stack: error.stack })
        }
    }
}

/**
 * Generate the PDF for a wallet-recharge fattura, store it, and deliver it
 * via WhatsApp to the customer's phone number. Called for both newly-created
 * fatture and for backfills (existing fattura with no pdf_url).
 * Returns the public pdf_url, or null if upload failed.
 */
/**
 * Fattura dell'iscrizione DR7 Club.
 *
 * Gemella di handleWalletPurchaseFattura: stessa capability (l'id della riga
 * pagata al posto del token), stessa numerazione atomica, stesso PDF via
 * WhatsApp, stesso invio allo SDI quando il cliente ha CF o P.IVA.
 * Cambia la tabella (membership_purchases) e la descrizione della riga.
 */
async function handleMembershipPurchaseFattura(
    purchaseId: string,
    purchaseData: Record<string, any> | null | undefined,
    includeIVA: boolean,
): Promise<{ statusCode: number; body: string }> {
    try {
        const dynamicVatRate = await loadVatRate()

        // 1. La riga dell'iscrizione, e deve risultare pagata.
        const { data: purchase, error: purchErr } = await supabase
            .from('membership_purchases')
            .select('*')
            .eq('id', purchaseId)
            .single()

        if (purchErr || !purchase) {
            return { statusCode: 404, body: JSON.stringify({ error: 'Membership purchase not found', purchaseId }) }
        }
        const PAID_STATUSES = ['succeeded', 'completed', 'paid']
        if (!PAID_STATUSES.includes(String(purchase.payment_status || '').toLowerCase())) {
            return { statusCode: 400, body: JSON.stringify({ error: `Purchase not paid (status: ${purchase.payment_status})` }) }
        }

        // 2. Il cliente. Prima per id, poi per user_id: sono due modi di
        // collegare la stessa persona a customers_extended.
        const userId = purchase.user_id
        let customerData: any = null
        if (userId) {
            const { data: byId } = await supabase
                .from('customers_extended')
                .select('*')
                .eq('id', userId)
                .maybeSingle()
            customerData = byId
            if (!customerData) {
                const { data: byUserId } = await supabase
                    .from('customers_extended')
                    .select('*')
                    .eq('user_id', userId)
                    .maybeSingle()
                customerData = byUserId
            }
        }

        // 3. Una sola fattura per iscrizione: il callback Nexi puo' arrivare
        // piu' volte. Se esiste ma le manca il PDF, lo si rifa'.
        const notesMarker = `membership_purchase:${purchaseId}`
        const { data: existingFattura } = await supabase
            .from('fatture')
            .select('*')
            .eq('note', notesMarker)
            .maybeSingle()
        if (existingFattura) {
            console.log(`[Club Fattura] Già generata per ${purchaseId}: ${existingFattura.numero_fattura}`)
            if (!existingFattura.pdf_url) {
                const backfilledUrl = await sendWalletFatturaPdfAndWhatsApp(existingFattura, customerData)
                return {
                    statusCode: 200,
                    body: JSON.stringify({
                        message: 'Fattura already existed — PDF and WhatsApp backfilled',
                        invoice: { ...existingFattura, pdf_url: backfilledUrl },
                        backfilled: true,
                    })
                }
            }
            return { statusCode: 200, body: JSON.stringify({ message: 'Fattura already exists', invoice: existingFattura, skipped: true }) }
        }

        // 4. L'importo pagato con la carta e' LORDO (IVA inclusa).
        const paidAmount = Number(purchase.price ?? purchaseData?.price ?? 0)
        if (!(paidAmount > 0)) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Invalid purchase amount (0 or missing)' }) }
        }
        const vatRate = includeIVA ? dynamicVatRate : 0
        const vatDivisor = includeIVA ? 1 + dynamicVatRate / 100 : 1
        const netUnit = Number((paidAmount / vatDivisor).toFixed(2))

        const cicloRaw = String(purchase.billing_cycle || purchaseData?.billingCycle || '').toLowerCase()
        const ciclo = cicloRaw === 'monthly' ? 'Mensile' : cicloRaw === 'annually' || cicloRaw === 'annual' || cicloRaw === 'yearly' ? 'Annuale' : ''
        const nomePiano = purchase.tier_name || purchaseData?.tierName || 'DR7 Club'
        const descr = ciclo
            ? `Iscrizione DR7 Club - ${nomePiano} (${ciclo})`
            : `Iscrizione DR7 Club - ${nomePiano}`

        const items = [{
            description: descr,
            unit_price: netUnit,
            quantity: 1,
            vat_rate: vatRate,
            total: netUnit,
        }]
        const subtotal = netUnit
        // L'IVA e' la differenza, non il netto per l'aliquota: cosi' il totale
        // resta al centesimo quello che il cliente ha pagato.
        const total = paidAmount
        const vatAmount = Number((total - subtotal).toFixed(2))

        // 5. Numero fattura: stessa sequenza atomica del resto.
        const currentYear = new Date().getFullYear()
        let invoiceNumber = ''
        for (let attempt = 0; attempt < 5; attempt++) {
            const { data: seqResult, error: seqError } = await supabase.rpc('next_invoice_number', { p_year: currentYear })
            if (seqError || seqResult == null) {
                console.error('[Club Fattura] Sequence error:', seqError)
                return { statusCode: 500, body: JSON.stringify({ error: 'Failed to generate invoice number' }) }
            }
            const candidate = `DR7-${currentYear}-${String(seqResult).padStart(4, '0')}`
            const { data: exist } = await supabase.from('fatture').select('id').eq('numero_fattura', candidate).maybeSingle()
            if (!exist) { invoiceNumber = candidate; break }
        }
        if (!invoiceNumber) {
            return { statusCode: 500, body: JSON.stringify({ error: 'Failed to generate unique invoice number' }) }
        }

        // 6. Intestazione. L'indirizzo si compone in un posto solo: senza via
        // non si scrive niente, altrimenti esce una fattura con dentro "CA".
        const fullAddress = componiIndirizzo({
            via: customerData?.indirizzo || '',
            civico: customerData?.numero_civico || '',
            cap: customerData?.codice_postale || customerData?.cap || '',
            citta: customerData?.citta || customerData?.citta_residenza || '',
            provincia: customerData?.provincia || customerData?.provincia_residenza || '',
        })
        const isAziendaCustomer = customerData?.tipo_cliente === 'azienda' || customerData?.tipo_cliente === 'pubblica_amministrazione'
        const customerName = isAziendaCustomer
            ? (customerData?.ragione_sociale || customerData?.denominazione || customerData?.fullName || 'Cliente')
            : (customerData?.nome
                ? `${customerData.nome} ${customerData.cognome || ''}`.trim()
                : (customerData?.ragione_sociale || customerData?.denominazione || customerData?.fullName || 'Cliente'))

        const italyDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
        const invoiceData: Record<string, any> = {
            numero_fattura: invoiceNumber,
            data_emissione: italyDate,
            importo_totale: total,
            stato: 'paid',
            customer_name: customerName,
            customer_address: fullAddress,
            customer_phone: customerData?.telefono || customerData?.phone || '',
            customer_email: customerData?.email || '',
            customer_tax_code: customerData?.codice_fiscale || '',
            customer_vat: customerData?.partita_iva || '',
            booking_id: null,
            items,
            subtotal,
            vat_amount: vatAmount,
            exempt_amount: 0,
            sdi_status: 'draft',
            note: notesMarker,
            // 17/09/2026: stessa chiave della nota, unica a database — due
            // callback insieme non emettono piu' due fatture.
            fattura_dedup_key: notesMarker,
            updated_at: new Date().toISOString(),
        }

        const { data: invoice, error: insertError } = await supabase
            .from('fatture')
            .insert([invoiceData])
            .select()
            .single()

        if (insertError && (insertError as any).code === '23505') {
            console.warn(`[Club Fattura] ${notesMarker} gia' in emissione da un'altra chiamata`)
            return { statusCode: 200, body: JSON.stringify({ message: 'Fattura already exists', skipped: true }) }
        }
        if (insertError || !invoice) {
            console.error('[Club Fattura] Insert failed:', insertError)
            return { statusCode: 500, body: JSON.stringify({ error: 'Failed to insert fattura', details: insertError?.message }) }
        }

        // 7. PDF + WhatsApp, poi SDI. Se falliscono la fattura resta salvata.
        const clubPdfUrl = await sendWalletFatturaPdfAndWhatsApp(invoice as any, customerData)

        if (invoice.customer_tax_code || invoice.customer_vat) {
            try {
                const xmlContent = generateFatturaXML(invoice as any)
                const filename = generateInvoiceFilename(invoice as any)
                const arubaResult = await uploadInvoiceToAruba(xmlContent, filename)
                await supabase.from('fatture').update({
                    sdi_status: 'sending',
                    aruba_invoice_id: arubaResult.id,
                    xml_filename: filename,
                    aruba_upload_filename: arubaResult.filename,
                    sdi_sent_at: new Date().toISOString(),
                }).eq('id', invoice.id)
                console.log('[Club Fattura] Inviata allo SDI:', arubaResult.id)
            } catch (sdiErr: any) {
                console.error('[Club Fattura] Invio SDI fallito (fattura salvata come bozza):', sdiErr?.message)
                await supabase.from('fatture').update({
                    sdi_response: { auto_send_error: String(sdiErr?.message || sdiErr), at: new Date().toISOString() }
                }).eq('id', invoice.id)
            }
        } else {
            console.log('[Club Fattura] Nessun codice fiscale: SDI saltato')
        }

        return {
            statusCode: 200,
            body: JSON.stringify({ success: true, invoice, pdfUrl: clubPdfUrl, message: 'Membership purchase fattura generated' })
        }
    } catch (error: any) {
        console.error('[Club Fattura] Errore inatteso:', error)
        return { statusCode: 500, body: JSON.stringify({ error: error.message || 'Unexpected error', stack: error.stack }) }
    }
}

/**
 * Fattura dell'acquisto di una PREVENDITA (pacchetto di utilizzi pagato in
 * anticipo). Gemella delle due sopra: stessa capability, stessa numerazione
 * atomica, stesso PDF via WhatsApp, stesso invio allo SDI.
 *
 * Cambia la tabella (prevendite_clienti) e una cosa in piu': i dati fiscali si
 * leggono anche DALLA RIGA dell'acquisto. Il sito li salva li' al momento del
 * pagamento, e capita spesso che la scheda cliente sia ancora vuota (i dati
 * dell'iscrizione restano nei metadati auth finche' una UPDATE non li copia).
 * Senza questa riserva usciva una fattura senza indirizzo ne' codice fiscale,
 * quindi non mandabile allo SDI.
 */
async function handlePrevenditaFattura(
    purchaseId: string,
    purchaseData: Record<string, any> | null | undefined,
    includeIVA: boolean,
): Promise<{ statusCode: number; body: string }> {
    try {
        const dynamicVatRate = await loadVatRate()

        const { data: acquisto, error: errAcquisto } = await supabase
            .from('prevendite_clienti')
            .select('*')
            .eq('id', purchaseId)
            .single()

        if (errAcquisto || !acquisto) {
            return { statusCode: 404, body: JSON.stringify({ error: 'Prevendita non trovata', purchaseId }) }
        }
        const PAID_STATUSES = ['succeeded', 'completed', 'paid']
        if (!PAID_STATUSES.includes(String(acquisto.payment_status || '').toLowerCase())) {
            return { statusCode: 400, body: JSON.stringify({ error: `Prevendita non pagata (stato: ${acquisto.payment_status})` }) }
        }

        const userId = acquisto.user_id
        let customerData: any = null
        if (userId) {
            const { data: byId } = await supabase.from('customers_extended').select('*').eq('id', userId).maybeSingle()
            customerData = byId
            if (!customerData) {
                const { data: byUserId } = await supabase.from('customers_extended').select('*').eq('user_id', userId).maybeSingle()
                customerData = byUserId
            }
        }

        const notesMarker = `prevendita_purchase:${purchaseId}`
        const { data: existingFattura } = await supabase
            .from('fatture')
            .select('*')
            .eq('note', notesMarker)
            .maybeSingle()
        if (existingFattura) {
            console.log(`[Prevendita Fattura] Gia' generata per ${purchaseId}: ${existingFattura.numero_fattura}`)
            if (!existingFattura.pdf_url) {
                const backfilledUrl = await sendWalletFatturaPdfAndWhatsApp(existingFattura, customerData)
                return {
                    statusCode: 200,
                    body: JSON.stringify({
                        message: 'Fattura already existed — PDF and WhatsApp backfilled',
                        invoice: { ...existingFattura, pdf_url: backfilledUrl },
                        backfilled: true,
                    })
                }
            }
            return { statusCode: 200, body: JSON.stringify({ message: 'Fattura already exists', invoice: existingFattura, skipped: true }) }
        }

        // L'importo pagato con la carta e' LORDO (IVA inclusa).
        const paidAmount = Number(acquisto.prezzo_pagato ?? purchaseData?.amount ?? 0)
        if (!(paidAmount > 0)) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Importo della prevendita non valido' }) }
        }
        const vatRate = includeIVA ? dynamicVatRate : 0
        const vatDivisor = includeIVA ? 1 + dynamicVatRate / 100 : 1
        const netUnit = Number((paidAmount / vatDivisor).toFixed(2))

        const utilizzi = Number(acquisto.utilizzi_iniziali || 0)
        const descr = utilizzi > 0
            ? `Prevendita DR7 - ${acquisto.nome} (${utilizzi} utilizzi)`
            : `Prevendita DR7 - ${acquisto.nome}`

        const items = [{
            description: descr,
            unit_price: netUnit,
            quantity: 1,
            vat_rate: vatRate,
            total: netUnit,
        }]
        const subtotal = netUnit
        const total = paidAmount
        // L'IVA e' la differenza, non il netto per l'aliquota: il totale deve
        // restare al centesimo quello che il cliente ha pagato.
        const vatAmount = Number((total - subtotal).toFixed(2))

        const currentYear = new Date().getFullYear()
        let invoiceNumber = ''
        for (let attempt = 0; attempt < 5; attempt++) {
            const { data: seqResult, error: seqError } = await supabase.rpc('next_invoice_number', { p_year: currentYear })
            if (seqError || seqResult == null) {
                console.error('[Prevendita Fattura] Sequence error:', seqError)
                return { statusCode: 500, body: JSON.stringify({ error: 'Failed to generate invoice number' }) }
            }
            const candidate = `DR7-${currentYear}-${String(seqResult).padStart(4, '0')}`
            const { data: exist } = await supabase.from('fatture').select('id').eq('numero_fattura', candidate).maybeSingle()
            if (!exist) { invoiceNumber = candidate; break }
        }
        if (!invoiceNumber) {
            return { statusCode: 500, body: JSON.stringify({ error: 'Failed to generate unique invoice number' }) }
        }

        const fullAddress = componiIndirizzo({
            via: customerData?.indirizzo || acquisto.customer_indirizzo || '',
            civico: customerData?.numero_civico || acquisto.customer_numero_civico || '',
            cap: customerData?.codice_postale || customerData?.cap || acquisto.customer_cap || '',
            citta: customerData?.citta || customerData?.citta_residenza || acquisto.customer_citta || '',
            provincia: customerData?.provincia || customerData?.provincia_residenza || acquisto.customer_provincia || '',
        })
        const isAziendaCustomer = customerData?.tipo_cliente === 'azienda' || customerData?.tipo_cliente === 'pubblica_amministrazione'
        const customerName = isAziendaCustomer
            ? (customerData?.ragione_sociale || customerData?.denominazione || acquisto.customer_nome || 'Cliente')
            : (customerData?.nome
                ? `${customerData.nome} ${customerData.cognome || ''}`.trim()
                : (customerData?.ragione_sociale || customerData?.denominazione || acquisto.customer_nome || 'Cliente'))

        const italyDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
        const invoiceData: Record<string, any> = {
            numero_fattura: invoiceNumber,
            data_emissione: italyDate,
            importo_totale: total,
            stato: 'paid',
            customer_name: customerName,
            customer_address: fullAddress,
            customer_phone: customerData?.telefono || customerData?.phone || acquisto.customer_telefono || '',
            customer_email: customerData?.email || acquisto.customer_email || '',
            customer_tax_code: customerData?.codice_fiscale || acquisto.customer_codice_fiscale || '',
            customer_vat: customerData?.partita_iva || '',
            booking_id: null,
            items,
            subtotal,
            vat_amount: vatAmount,
            exempt_amount: 0,
            sdi_status: 'draft',
            note: notesMarker,
            // 17/09/2026: stessa chiave della nota, unica a database — due
            // callback insieme non emettono piu' due fatture.
            fattura_dedup_key: notesMarker,
            updated_at: new Date().toISOString(),
        }

        const { data: invoice, error: insertError } = await supabase
            .from('fatture')
            .insert([invoiceData])
            .select()
            .single()

        if (insertError && (insertError as any).code === '23505') {
            console.warn(`[Prevendita Fattura] ${notesMarker} gia' in emissione da un'altra chiamata`)
            return { statusCode: 200, body: JSON.stringify({ message: 'Fattura already exists', skipped: true }) }
        }
        if (insertError || !invoice) {
            console.error('[Prevendita Fattura] Insert failed:', insertError)
            return { statusCode: 500, body: JSON.stringify({ error: 'Failed to insert fattura', details: insertError?.message }) }
        }

        const pdfUrl = await sendWalletFatturaPdfAndWhatsApp(invoice as any, customerData)

        if (invoice.customer_tax_code || invoice.customer_vat) {
            try {
                const xmlContent = generateFatturaXML(invoice as any)
                const filename = generateInvoiceFilename(invoice as any)
                const arubaResult = await uploadInvoiceToAruba(xmlContent, filename)
                await supabase.from('fatture').update({
                    sdi_status: 'sending',
                    aruba_invoice_id: arubaResult.id,
                    xml_filename: filename,
                    aruba_upload_filename: arubaResult.filename,
                    sdi_sent_at: new Date().toISOString(),
                }).eq('id', invoice.id)
                console.log('[Prevendita Fattura] Inviata allo SDI:', arubaResult.id)
            } catch (sdiErr: any) {
                console.error('[Prevendita Fattura] Invio SDI fallito (fattura salvata come bozza):', sdiErr?.message)
                await supabase.from('fatture').update({
                    sdi_response: { auto_send_error: String(sdiErr?.message || sdiErr), at: new Date().toISOString() }
                }).eq('id', invoice.id)
            }
        } else {
            console.log('[Prevendita Fattura] Nessun codice fiscale: SDI saltato')
        }

        return {
            statusCode: 200,
            body: JSON.stringify({ success: true, invoice, pdfUrl, message: 'Prevendita fattura generated' })
        }
    } catch (error: any) {
        console.error('[Prevendita Fattura] Errore inatteso:', error)
        return { statusCode: 500, body: JSON.stringify({ error: error.message || 'Unexpected error' }) }
    }
}

/**
 * 19/11/2026: fattura dei link di pagamento creati dal tab Clienti.
 *
 * Regola della direzione: se il cliente ha i dati di fatturazione la fattura
 * parte al pagamento; se mancano non parte, e parte appena vengono inseriti
 * (il tab Clienti richiama questa funzione con customerId dopo il salvataggio).
 * Dati minimi: codice fiscale o partita IVA, e indirizzo.
 * Idempotente: chiave `link_cliente:<transaction id>` unica a database.
 */
async function handleLinkClienteFattura(
    transactionId: string | null,
    customerId: string | null,
): Promise<{ statusCode: number; body: string }> {
    try {
        let q = supabase.from('nexi_transactions').select('*').is('booking_id', null).in('status', ['completed', 'succeeded', 'paid'])
        if (transactionId) q = q.eq('id', transactionId)
        else if (customerId) q = q.eq('metadata->>customer_id', customerId)
        else return { statusCode: 400, body: JSON.stringify({ error: 'purchaseId o customerId obbligatorio' }) }
        const { data: transazioni, error: errTx } = await q.limit(50)
        if (errTx) return { statusCode: 500, body: JSON.stringify({ error: errTx.message }) }
        const righe = (transazioni || []).filter((t: any) => (t.metadata?.payment_purpose || '') === 'cliente')
        if (!righe.length) return { statusCode: 200, body: JSON.stringify({ skipped: true, reason: 'nessun_link_cliente_pagato' }) }

        const dynamicVatRate = await loadVatRate()
        const esiti: any[] = []
        for (const tx of righe) {
            const notesMarker = `link_cliente:${tx.id}`
            const { data: esistente } = await supabase.from('fatture').select('id, numero_fattura').eq('fattura_dedup_key', notesMarker).maybeSingle()
            if (esistente) { esiti.push({ id: tx.id, skipped: 'gia_emessa', numero: esistente.numero_fattura }); continue }

            const meta = tx.metadata || {}
            const email = String(tx.customer_email || meta.customer_email || '').toLowerCase().trim()
            let customerData: any = null
            if (meta.customer_id) {
                const { data } = await supabase.from('customers_extended').select('*').eq('id', meta.customer_id).maybeSingle()
                customerData = data
            }
            if (!customerData && email) {
                const { data } = await supabase.from('customers_extended').select('*').eq('email', email).maybeSingle()
                customerData = data
            }

            const fullAddress = componiIndirizzo({
                via: customerData?.indirizzo || '',
                civico: customerData?.numero_civico || '',
                cap: customerData?.codice_postale || customerData?.cap || '',
                citta: customerData?.citta || customerData?.citta_residenza || '',
                provincia: customerData?.provincia || customerData?.provincia_residenza || '',
            })
            const taxCode = String(customerData?.codice_fiscale || '').trim()
            const vat = String(customerData?.partita_iva || '').trim()
            if (!customerData || (!taxCode && !vat) || !String(customerData?.indirizzo || '').trim()) {
                // Dati mancanti: niente fattura ora, si riprova al salvataggio del cliente.
                await supabase.from('nexi_transactions').update({
                    metadata: { ...meta, fattura_in_attesa_dati: true },
                    updated_at: new Date().toISOString(),
                }).eq('id', tx.id)
                esiti.push({ id: tx.id, skipped: 'dati_mancanti' })
                continue
            }

            const paidAmount = Number(tx.amount_cents || 0) / 100
            if (!(paidAmount > 0)) { esiti.push({ id: tx.id, skipped: 'importo_zero' }); continue }
            const netUnit = Number((paidAmount / (1 + dynamicVatRate / 100)).toFixed(2))
            const items = [{
                description: String(tx.description || 'Pagamento DR7').trim(),
                unit_price: netUnit,
                quantity: 1,
                vat_rate: dynamicVatRate,
                total: netUnit,
            }]
            const vatAmount = Number((paidAmount - netUnit).toFixed(2))

            const currentYear = new Date().getFullYear()
            let invoiceNumber = ''
            for (let attempt = 0; attempt < 5; attempt++) {
                const { data: seqResult, error: seqError } = await supabase.rpc('next_invoice_number', { p_year: currentYear })
                if (seqError || seqResult == null) break
                const candidate = `DR7-${currentYear}-${String(seqResult).padStart(4, '0')}`
                const { data: exist } = await supabase.from('fatture').select('id').eq('numero_fattura', candidate).maybeSingle()
                if (!exist) { invoiceNumber = candidate; break }
            }
            if (!invoiceNumber) { esiti.push({ id: tx.id, error: 'numero_fattura' }); continue }

            const isAzienda = customerData?.tipo_cliente === 'azienda' || customerData?.tipo_cliente === 'pubblica_amministrazione'
            const customerName = isAzienda
                ? (customerData?.ragione_sociale || customerData?.denominazione || 'Cliente')
                : (customerData?.nome ? `${customerData.nome} ${customerData.cognome || ''}`.trim() : (customerData?.ragione_sociale || customerData?.full_name || 'Cliente'))

            const invoiceData: Record<string, any> = {
                numero_fattura: invoiceNumber,
                data_emissione: new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' }),
                importo_totale: paidAmount,
                stato: 'paid',
                customer_name: customerName,
                customer_address: fullAddress,
                customer_phone: customerData?.telefono || customerData?.phone || '',
                customer_email: customerData?.email || email,
                customer_tax_code: taxCode,
                customer_vat: vat,
                booking_id: null,
                items,
                subtotal: netUnit,
                vat_amount: vatAmount,
                exempt_amount: 0,
                sdi_status: 'draft',
                note: notesMarker,
                fattura_dedup_key: notesMarker,
                updated_at: new Date().toISOString(),
            }
            const { data: invoice, error: insertError } = await supabase.from('fatture').insert([invoiceData]).select().single()
            if (insertError && (insertError as any).code === '23505') { esiti.push({ id: tx.id, skipped: 'gia_in_emissione' }); continue }
            if (insertError || !invoice) { esiti.push({ id: tx.id, error: insertError?.message || 'insert' }); continue }

            await supabase.from('nexi_transactions').update({
                metadata: { ...meta, fattura_in_attesa_dati: false, fattura_id: invoice.id, fattura_numero: invoice.numero_fattura },
                updated_at: new Date().toISOString(),
            }).eq('id', tx.id)

            const pdfUrl = await sendWalletFatturaPdfAndWhatsApp(invoice as any, customerData)
            try {
                const xmlContent = generateFatturaXML(invoice as any)
                const filename = generateInvoiceFilename(invoice as any)
                const arubaResult = await uploadInvoiceToAruba(xmlContent, filename)
                await supabase.from('fatture').update({
                    sdi_status: 'sending',
                    aruba_invoice_id: arubaResult.id,
                    xml_filename: filename,
                    aruba_upload_filename: arubaResult.filename,
                    sdi_sent_at: new Date().toISOString(),
                }).eq('id', invoice.id)
            } catch (sdiErr: any) {
                console.error('[Link Cliente Fattura] Invio SDI fallito (bozza):', sdiErr?.message)
                await supabase.from('fatture').update({
                    sdi_response: { auto_send_error: String(sdiErr?.message || sdiErr), at: new Date().toISOString() }
                }).eq('id', invoice.id)
            }
            console.log(`[Link Cliente Fattura] ${invoice.numero_fattura} per transazione ${tx.id}`)
            esiti.push({ id: tx.id, numero: invoice.numero_fattura, pdfUrl, nuova: true })
        }
        return { statusCode: 200, body: JSON.stringify({ success: true, esiti }) }
    } catch (error: any) {
        console.error('[Link Cliente Fattura] Errore inatteso:', error)
        return { statusCode: 500, body: JSON.stringify({ error: error.message || 'Unexpected error' }) }
    }
}

async function sendWalletFatturaPdfAndWhatsApp(
    invoice: any,
    customerData: any
): Promise<string | null> {
    let prenotato = false
    try {
        const pdfBytes = await generateInvoicePDF(invoice)
        const pdfFileName = percorsoStorage(`fattura_${invoice.numero_fattura.replace(/\//g, '-')}_${Date.now()}.pdf`)

        const { error: uploadError } = await supabase.storage
            .from('invoices')
            .upload(pdfFileName, pdfBytes, { contentType: 'application/pdf', upsert: true })

        if (uploadError) {
            console.error('[Wallet Fattura PDF] Storage upload failed:', uploadError.message)
            return null
        }

        const { data: { publicUrl } } = supabase.storage
            .from('invoices')
            .getPublicUrl(pdfFileName)

        console.log('[Wallet Fattura PDF] Uploaded:', publicUrl)
        await supabase.from('fatture').update({ pdf_url: publicUrl }).eq('id', invoice.id)

        const customerPhone = invoice.customer_phone || customerData?.telefono || customerData?.phone || ''
        if (!customerPhone) {
            console.log('[Wallet Fattura PDF] No customer phone — skipping WhatsApp send')
            return publicUrl
        }
        if (!GREEN_API_INSTANCE_ID || !GREEN_API_TOKEN) {
            console.log('[Wallet Fattura PDF] Green API not configured — skipping WhatsApp send')
            return publicUrl
        }

        // Interruttore System Control: WhatsApp spento = PDF salvato, non inviato.
        const fermaWa = await funzioneFerma('invio_whatsapp')
        if (fermaWa) {
            console.warn('[generate-invoice-from-booking] invio saltato: ' + fermaWa)
            return publicUrl
        }

        // Stessa protezione del ramo prenotazione: la pagina di successo del
        // sito e il callback Nexi chiamano ENTRAMBI, e il backfill qui sopra
        // rientra da capo quando `pdf_url` manca.
        if (!(await riservaInvioWhatsappFattura(invoice.id))) {
            return publicUrl
        }
        prenotato = true

        let cleanPhone = String(customerPhone).replace(/\D/g, '')
        if (cleanPhone.startsWith('00')) cleanPhone = cleanPhone.substring(2)
        if (cleanPhone.length === 10) cleanPhone = '39' + cleanPhone

        const greenApiUrl = `https://api.greenapi.com/waInstance${GREEN_API_INSTANCE_ID}/sendFileByUrl/${GREEN_API_TOKEN}`
        const caption = await nellaLinguaDelTelefono(cleanPhone, (await renderTemplate('invoice_pdf_whatsapp', { numero_fattura: invoice.numero_fattura })) ?? '')
        let waEsito: EsitoGreenApi
        try {
            const waResponse = await fetch(greenApiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chatId: `${cleanPhone}@c.us`,
                    urlFile: publicUrl,
                    fileName: `Fattura_${invoice.numero_fattura}.pdf`,
                    caption
                })
            })
            waEsito = classificaRispostaGreenApi(waResponse.status, leggiCorpo(await waResponse.text()))
        } catch (fetchErr: unknown) {
            waEsito = classificaEccezioneGreenApi(fetchErr)
        }
        await registraLogPdfFattura(invoice, cleanPhone, caption, waEsito)

        if (waEsito.tipo === 'inviato') {
            console.log('[Wallet Fattura PDF] Sent via WhatsApp:', waEsito.idMessage)
        } else {
            console.error('[Wallet Fattura PDF] WhatsApp send failed:', waEsito.motivo)
            await rilasciaInvioWhatsappFattura(invoice.id)
        }
        return publicUrl
    } catch (err: any) {
        console.error('[Wallet Fattura PDF] Helper failed (non-blocking):', err.message)
        // Se l'errore e' arrivato dopo la prenotazione dell'invio va rilasciata,
        // altrimenti il PDF non partirebbe piu' per nessun tentativo.
        if (prenotato && invoice?.id) await rilasciaInvioWhatsappFattura(invoice.id)
        return null
    }
}
