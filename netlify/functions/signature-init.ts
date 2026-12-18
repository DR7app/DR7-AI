import { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import crypto from 'crypto'
import { renderTemplate } from './utils/messageTemplates'
import { nuovoTokenFirma } from './utils/tokenFirma'
import { funzioneFerma, businessDaServiceType } from './utils/systemControl'
import { langFromPhone, nellaLinguaDelTelefono } from './utils/i18n'
import { loadBusinessConfig } from './utils/businessConfig'
import { normalizzaInvioContratto, istanteInvioContratto, scadenzaLinkFirma } from '../../src/utils/invioContratto'
import { isPrenotazioneTour } from '../../src/utils/prenotazioneTour'
import { segnaMittente } from './utils/mittenteFirma'

const supabaseUrl = process.env.VITE_SUPABASE_URL!
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY!
const supabase = createClient(supabaseUrl, supabaseServiceKey)

const GREEN_API_INSTANCE_ID = process.env.GREEN_API_INSTANCE_ID
const GREEN_API_TOKEN = process.env.GREEN_API_TOKEN

const SIGNING_BASE_URL = process.env.SIGNING_BASE_URL || 'https://dr7trust.com'
// La validita' del link si sceglie in Centralina Pro > Contratto & Modifiche
// > Invio contratto (default 12 ore, come prima): vedi src/utils/invioContratto.ts.

function cleanPhone(phone: string): string {
    let cleaned = phone.replace(/\D/g, '')
    if (cleaned.startsWith('00')) cleaned = cleaned.substring(2)
    if (cleaned.length === 10 && cleaned.startsWith('3')) cleaned = '39' + cleaned
    return cleaned
}

interface SignerInfo {
    name: string
    email: string
    phone: string
    role: string // '1_guidatore', '2_guidatore', 'garante'
}

async function sendWhatsAppSigningLink(
    phone: string,
    signerName: string,
    contractNumber: string,
    signingUrl: string
): Promise<boolean> {
    if (!phone || !GREEN_API_INSTANCE_ID || !GREEN_API_TOKEN) return false

    // Interruttore System Control: WhatsApp spento = link non inviato.
    const fermaWa = await funzioneFerma('invio_whatsapp')
    if (fermaWa) { console.warn('[signature-init] invio saltato: ' + fermaWa); return false }

    try {
        const cleanedPhone = cleanPhone(phone)
        const chatId = `${cleanedPhone}@c.us`
        const greenApiUrl = `https://api.greenapi.com/waInstance${GREEN_API_INSTANCE_ID}/sendMessage/${GREEN_API_TOKEN}`

        const sigMessage = await renderTemplate('signature_request_link', { signerName, contractNumber, signingUrl })
        if (sigMessage === null) {
            console.log('[signature-init] Template "signature_request_link" missing/disabled — skipping send')
            return false
        }

        const waResponse = await fetch(greenApiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chatId,
                message: await nellaLinguaDelTelefono(cleanedPhone, sigMessage)
            })
        })

        const waResult = await waResponse.json()
        if (waResponse.ok && waResult.idMessage) {
            console.log(`[signature-init] Signing link sent via WhatsApp to ${cleanedPhone} for ${signerName}`)

            // Log to sent_messages_log
            try {
                const sb = createClient(supabaseUrl, supabaseServiceKey)
                await sb.from('sent_messages_log').insert({
                    customer_name: signerName,
                    customer_phone: phone,
                    message_text: sigMessage,
                    template_label: 'Signature Request Link',
                    status: 'sent',
                })
            } catch (logErr) {
                console.error('Failed to log message:', logErr)
            }

            return true
        } else {
            console.warn(`[signature-init] WhatsApp failed for ${signerName}:`, waResult)
            return false
        }
    } catch (waErr: any) {
        console.warn(`[signature-init] WhatsApp error for ${signerName}:`, waErr.message)
        return false
    }
}

// 2026-05-30: NESSUN fallback email per la firma del contratto. Per scelta
// della direzione il link di firma va SOLO via WhatsApp (Green API). Non
// reintrodurre invii email/SMTP qui anche se il firmatario non ha WhatsApp.

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: JSON.stringify({ error: 'Method not allowed' }) }
    }

    try {
        // `resign`: la modifica impone la RIFIRMA (Centralina Pro > Contratto &
        // Modifiche). Allora il link va a TUTTI i firmatari, nessuno escluso.
        // `immediato`: invio chiesto da un operatore (Rinvia contratto, tab
        // Contratti, DR7 Trust) o dal cron dei contratti programmati. Ignora
        // l'anticipo di Centralina Pro e manda il link adesso.
        const { contractId, bookingId, resign, immediato } = JSON.parse(event.body || '{}')

        if (!contractId && !bookingId) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Contract ID or Booking ID is required' }) }
        }

        console.log(`[signature-init] Lookup — contractId="${contractId ?? 'none'}" bookingId="${bookingId ?? 'none'}"`)

        // Fetch contract
        let contract: any = null

        if (contractId) {
            const { data, error } = await supabase
                .from('contracts')
                .select('*')
                .eq('id', contractId)
                .maybeSingle()
            if (error) {
                console.warn(`[signature-init] contractId lookup error (id=${contractId}):`, error.message)
            } else if (data) {
                console.log(`[signature-init] Contract found by id: ${contractId}`)
                contract = data
            } else {
                console.warn(`[signature-init] No contract found by id=${contractId} — will fall back to bookingId lookup`)
            }
        }

        // Fall back to booking_id lookup when: no contractId provided, or contractId lookup returned nothing (e.g. RLS edge case)
        if (!contract && bookingId) {
            const { data, error, count } = await supabase
                .from('contracts')
                .select('*', { count: 'exact' })
                .eq('booking_id', bookingId)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle()
            if (error) {
                console.warn(`[signature-init] bookingId lookup error (booking_id=${bookingId}):`, error.message)
            } else if (data) {
                console.log(`[signature-init] Contract found by booking_id=${bookingId} (total rows for this booking: ${count ?? 'unknown'}, using most recent)`)
                contract = data
            } else {
                console.warn(`[signature-init] No contract found by booking_id=${bookingId}`)
            }
        }

        if (!contract) {
            const detail = contractId && bookingId
                ? `nessun contratto per id=${contractId} o booking_id=${bookingId}`
                : contractId
                    ? `nessun contratto per id=${contractId}`
                    : `nessun contratto per booking_id=${bookingId}`
            console.error(`[signature-init] Contract not found — ${detail}`)
            return { statusCode: 404, body: JSON.stringify({ error: `Contratto non trovato (${detail})` }) }
        }

        console.log(`[signature-init] Using contract id=${contract.id} number="${contract.contract_number}" booking_id="${contract.booking_id}"`)

        // 2026-06-06: NORMALIZZA alla riga contratto PIÙ RECENTE della
        // prenotazione. Una prenotazione può avere più righe in `contracts`
        // (duplicati legacy: booking_id ha un indice ma NESSUN vincolo unique).
        // generate-contract aggiorna SEMPRE la riga più recente per created_at,
        // ma il contractId passato dalla UI (ContrattoTab ordina per updated_at)
        // può puntare a una versione VECCHIA. Se la firma partisse da quella,
        // Trustera mostrerebbe il PDF vecchio anche dopo 10 rigenerazioni.
        // Allineiamo init → get → complete sulla stessa riga (la più recente)
        // così PDF e original_pdf_hash combaciano sempre con la versione fresca.
        const latestBookingId = bookingId || contract.booking_id
        if (latestBookingId) {
            const { data: latestContract } = await supabase
                .from('contracts')
                .select('*')
                .eq('booking_id', latestBookingId)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle()
            if (latestContract && latestContract.id !== contract.id) {
                console.log(`[signature-init] Overriding stale contract ${contract.id} → latest ${latestContract.id} (booking ${latestBookingId})`)
            }
            if (latestContract) contract = latestContract
        }

        // Refuse to send a signing link for a cancelled booking. Otherwise the
        // customer keeps receiving "Firma il contratto" WhatsApp messages for a
        // rental that no longer exists. This is the single bottleneck — every
        // signing send (manual resend, auto-trigger from payment callback,
        // post-booking webhook) flows through here.
        const guardBookingId = bookingId || contract.booking_id
        let serviceTypeFirma: string | null = null
        let ritiroMs: number | null = null
        if (guardBookingId) {
            const { data: bookingRow } = await supabase
                .from('bookings')
                .select('status, service_type, pickup_date, appointment_date, booking_details')
                .eq('id', guardBookingId)
                .maybeSingle()
            serviceTypeFirma = bookingRow?.service_type || null
            // Orario del ritiro: pickup_date per i noleggi, appointment_date per
            // lavaggio/meccanica (stessa regola di process-scheduled-system-messages-cron).
            const ritiroIso = bookingRow?.pickup_date || bookingRow?.appointment_date || null
            const t = ritiroIso ? Date.parse(ritiroIso) : NaN
            ritiroMs = Number.isFinite(t) ? t : null
            const status = String(bookingRow?.status || '').toLowerCase()
            if (status === 'cancelled' || status === 'annullata') {
                console.log(`[signature-init] Booking ${guardBookingId} is ${status} — refusing to send signing link`)
                // Also cancel any pending signature_requests for this booking so the
                // 30-min reminder cron doesn't pick them up later.
                await supabase
                    .from('signature_requests')
                    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
                    .eq('booking_id', guardBookingId)
                    .in('status', ['pending', 'otp_sent', 'otp_verified'])
                return {
                    statusCode: 409,
                    body: JSON.stringify({ error: 'Prenotazione annullata — il link di firma non viene inviato.' })
                }
            }
            // 02/12/2026 (direzione): tour con autista (anche Terra) = il cliente
            // e' passeggero, nessun link di firma (vale per invio programmato,
            // Segna Pagato, Rinvia e callback di pagamento).
            if (isPrenotazioneTour(bookingRow)) {
                console.log(`[signature-init] Booking ${guardBookingId} e' un tour con autista — nessun link di firma`)
                return {
                    statusCode: 409,
                    body: JSON.stringify({ error: 'Tour con autista — il contratto non va firmato.' })
                }
            }
        }

        if (!contract.pdf_url) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Il contratto non ha un PDF generato' }) }
        }

        // 15/10/2026: Centralina Pro > Contratto & Modifiche > Invio contratto.
        // Se l'anticipo scelto cade nel futuro, il link NON parte adesso: si
        // scrive l'orario in contratti_invio_programmato e lo manda
        // contratti-programmati-cron. I link gia' inviati restano validi.
        const { business: cfgBusiness, main: cfgMain } = await loadBusinessConfig(supabase, serviceTypeFirma)
        const invioCfg = normalizzaInvioContratto(
            (cfgBusiness as Record<string, unknown> | null)?.invio_contratto ?? (cfgMain as Record<string, unknown> | null)?.invio_contratto
        )
        const programmaBookingId = bookingId || contract.booking_id
        const inviaAlle = immediato ? null : istanteInvioContratto(invioCfg, ritiroMs)
        if (inviaAlle !== null && inviaAlle > Date.now() && programmaBookingId) {
            const { error: progErr } = await supabase
                .from('contratti_invio_programmato')
                .upsert({
                    booking_id: programmaBookingId,
                    invia_dopo: new Date(inviaAlle).toISOString(),
                    resign: !!resign,
                    stato: 'programmato',
                    tentativi: 0,
                    ultimo_errore: null,
                    aggiornato_at: new Date().toISOString(),
                }, { onConflict: 'booking_id' })
            if (!progErr) {
                const quando = new Date(inviaAlle).toLocaleString('it-IT', {
                    timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
                })
                console.log(`[signature-init] Booking ${programmaBookingId}: invio programmato per ${quando}`)
                return {
                    statusCode: 200,
                    body: JSON.stringify({
                        success: true,
                        programmato: true,
                        inviaDopo: new Date(inviaAlle).toISOString(),
                        message: `Contratto programmato: il link di firma partira' il ${quando}`,
                    })
                }
            }
            // Tabella non raggiungibile: meglio inviare subito che non inviare.
            console.warn('[signature-init] programmazione non salvata, invio immediato:', progErr.message)
        }

        // Interruttore System Control: firma spenta = nessun nuovo link e i
        // link gia' inviati restano validi (il controllo sta PRIMA di annullarli).
        const fermaFirma = await funzioneFerma('firma_elettronica', businessDaServiceType(serviceTypeFirma))
        if (fermaFirma) {
            return { statusCode: 503, body: JSON.stringify({ error: fermaFirma }) }
        }
        // Interruttore System Control: il link parte SOLO via WhatsApp, quindi con
        // WhatsApp spento non si annullano i link vecchi e non se ne crea uno
        // che nessuno ricevera'.
        const fermaWaFirma = await funzioneFerma('invio_whatsapp', businessDaServiceType(serviceTypeFirma))
        if (fermaWaFirma) {
            return { statusCode: 503, body: JSON.stringify({ error: fermaWaFirma, skipped: true, reason: 'invio_whatsapp_off' }) }
        }

        // Cancel any existing active signature requests for this contract OR booking.
        // Matching by booking_id as well guarantees stale links get killed even when
        // legacy duplicate contract rows point multiple sig requests at the same
        // booking (which used to happen when the old upsert silently inserted dupes).
        const activeStatuses = ['pending', 'otp_sent', 'otp_verified']
        const effBookingIdForCancel = bookingId || contract.booking_id
        const { data: byContract } = await supabase
            .from('signature_requests')
            .select('id, status')
            .eq('contract_id', contract.id)
            .in('status', activeStatuses)
        const { data: byBooking } = effBookingIdForCancel
            ? await supabase
                .from('signature_requests')
                .select('id, status')
                .eq('booking_id', effBookingIdForCancel)
                .in('status', activeStatuses)
            : { data: null }
        const seen = new Set<string>()
        const existingRequests = [...(byContract || []), ...(byBooking || [])].filter(r => {
            if (seen.has(r.id)) return false
            seen.add(r.id)
            return true
        })

        if (existingRequests && existingRequests.length > 0) {
            for (const req of existingRequests) {
                await supabase
                    .from('signature_requests')
                    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
                    .eq('id', req.id)

                await supabase.from('signature_audit_trail').insert({
                    signature_request_id: req.id,
                    event_type: 'request_cancelled',
                    event_description: 'Richiesta precedente annullata per creazione di una nuova',
                    metadata: { replaced_by: 'new_request' }
                })
            }
            console.log(`[signature-init] Cancelled ${existingRequests.length} existing requests`)
        }

        // 2026-05-30: firmatari che hanno GIÀ firmato. Su "rinvia contratto"
        // NON ricreiamo né reinviamo la loro richiesta — la firma resta valida
        // (vedi sopra: lo stato 'signed' non è tra activeStatuses, quindi non
        // viene annullato). Caso d'uso: sorpresa/regalo — il garante firma in
        // anticipo, poi più tardi si aggiungono i numeri degli altri guidatori
        // e si rinvia: firmano SOLO quelli che non avevano ancora firmato.
        // Match per RUOLO (stabile anche se cambiano i recapiti tra un invio e
        // l'altro: 1_guidatore, 2_guidatore, garante, fideiussore_1..3).
        // 2026-05-30 BUG FIX: la tabella signature_requests NON ha colonna 'role'
        // (vedi memory signature_requests_no_role_column). Il vecchio
        // .select('role') tornava undefined per ogni riga → il set era VUOTO →
        // nessuno veniva saltato → un firmatario già firmato (es. il garante
        // Daniele) riceveva di nuovo il link al "rinvia contratto". Ora
        // identifichiamo i firmatari già firmati per NOME + TELEFONO normalizzato
        // (colonne reali), e saltiamo quelli nel loop sotto.
        const normName = (s?: string | null) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
        const normPh = (s?: string | null) => String(s || '').replace(/[^0-9]/g, '').replace(/^0+/, '')

        // Hash the CURRENT PDF first — serve a confrontarlo con l'hash
        // salvato sulle vecchie firme. Se l'admin ha rigenerato il contratto
        // (cambio orari, modifica dati) l'hash cambia: in quel caso le firme
        // precedenti sono su una versione OBSOLETA del PDF e dobbiamo
        // reinviare a tutti, anche a chi aveva gia' firmato la versione vecchia.
        const pdfResponse = await fetch(contract.pdf_url)
        if (!pdfResponse.ok) {
            return { statusCode: 500, body: JSON.stringify({ error: 'Impossibile scaricare il PDF del contratto' }) }
        }
        const pdfBuffer = Buffer.from(await pdfResponse.arrayBuffer())
        const originalPdfHash = crypto.createHash('sha256').update(pdfBuffer).digest('hex')

        // 2026-06-01: filtra le firme "vecchie" — quelle con un original_pdf_hash
        // diverso dall'hash CORRENTE del PDF. Quelle sono firme su una versione
        // obsoleta (l'admin ha rigenerato il contratto) e NON devono bloccare il
        // reinvio. Prima il "skip se gia' firmato" usava SOLO nome/telefono,
        // quindi la rigenerazione faceva fallire silenziosamente l'invio: il
        // garante che aveva firmato la versione vecchia veniva saltato e non
        // riceveva la versione aggiornata da firmare di nuovo.
        const { data: signedByContract } = await supabase
            .from('signature_requests').select('signer_name, signer_phone, original_pdf_hash').eq('contract_id', contract.id).eq('status', 'signed')
        const { data: signedByBooking } = effBookingIdForCancel
            ? await supabase.from('signature_requests').select('signer_name, signer_phone, original_pdf_hash').eq('booking_id', effBookingIdForCancel).eq('status', 'signed')
            : { data: null }
        // Solo i NOMI: il telefono non identifica un firmatario (due lead
        // distinte possono condividerlo) — vedi roadmap #19 piu' avanti.
        // 2026-08-25 (direzione): "si c'est a resigner, ca doit etre resigne par
        // TOUS". Con resign:true la lista dei "gia' firmato" resta VUOTA: il
        // link riparte per cliente, secondo guidatore, garante e fideiussori.
        // Prima bastava che la firma del garante avesse `original_pdf_hash`
        // NULL (righe vecchie) perche' venisse considerata ancora valida: il
        // cliente riceveva il contratto da rifirmare e il garante niente.
        const signedNames = new Set<string>()
        for (const r of (resign ? [] : [...(signedByContract || []), ...(signedByBooking || [])])) {
            // Skip se questa firma e' su una versione obsoleta del PDF —
            // il signer deve firmare la nuova versione.
            const sigHash = (r as { original_pdf_hash?: string | null }).original_pdf_hash
            if (sigHash && sigHash !== originalPdfHash) continue
            const n = normName((r as { signer_name?: string }).signer_name); if (n) signedNames.add(n)
        }

        // Build list of all signers
        const signers: SignerInfo[] = []
        const effectiveBookingId = bookingId || contract.booking_id

        // 1st driver (main customer) — always present
        const signerName = contract.customer_name || 'Cliente'

        let customerPhone = ''

        // Fetch booking for additional signers + phone snapshot
        let booking: any = null
        if (effectiveBookingId) {
            const { data: bookingData } = await supabase
                .from('bookings')
                .select('customer_phone, booking_details')
                .eq('id', effectiveBookingId)
                .single()
            booking = bookingData
        }

        // 2026-05-30: LA SCHEDA CLIENTI È LA FONTE AUTOREVOLE per il telefono del
        // 1° guidatore. Se aggiorni il numero in Clienti, il rinvio del contratto
        // DEVE usare quello nuovo — non lo snapshot vecchio salvato sul contratto
        // o sul booking (caso Edoardo: prenotazione sorpresa senza numero, numero
        // aggiunto dopo in Clienti). Quindi proviamo PRIMA il profilo live
        // (customerId → email → nome+cognome); solo se non lo troviamo cadiamo
        // sullo snapshot di booking/contract.
        const liveCustId = booking?.booking_details?.customer?.customerId
            || booking?.booking_details?.customer?.id
            || booking?.user_id
        if (liveCustId) {
            const { data: c } = await supabase
                .from('customers_extended')
                .select('telefono')
                .eq('id', liveCustId)
                .maybeSingle()
            if (c?.telefono) customerPhone = c.telefono
        }
        if (!customerPhone && contract.customer_email) {
            const { data: customer } = await supabase
                .from('customers_extended')
                .select('telefono')
                .ilike('email', contract.customer_email)
                .maybeSingle()
            if (customer?.telefono) customerPhone = customer.telefono
        }
        if (!customerPhone && signerName && signerName !== 'Cliente') {
            const parts = signerName.trim().split(/\s+/)
            if (parts.length >= 2) {
                const nome = parts.slice(0, -1).join(' ')
                const cognome = parts[parts.length - 1]
                const { data: c } = await supabase
                    .from('customers_extended')
                    .select('telefono')
                    .ilike('nome', nome)
                    .ilike('cognome', cognome)
                    .maybeSingle()
                if (c?.telefono) customerPhone = c.telefono
            }
        }
        // Fallback finale: snapshot salvato su contract/booking (se il profilo
        // live non ha un numero, usiamo l'ultimo dato disponibile).
        if (!customerPhone) {
            customerPhone = contract.customer_phone
                || booking?.customer_phone
                || booking?.booking_details?.customer?.phone
                || ''
        }

        // 2026-05-30: NON bloccare più l'intero invio quando SOLO il 1°
        // guidatore è privo di contatti. Il contratto deve poter partire verso
        // il garante / 2° guidatore / fideiussori che hanno un recapito (caso:
        // prenotazione con garante in cui il 1° guidatore volutamente non ha
        // telefono). Il 1° guidatore resta firmatario (deve comunque firmare),
        // ma se non ha né telefono né email non gli viene inviato nulla. Il
        // controllo "nessun destinatario raggiungibile" è spostato DOPO la
        // costruzione della lista firmatari (vedi più sotto). Email mancante:
        // sintetizziamo un placeholder per soddisfare il vincolo NOT-NULL.
        const signerEmail = contract.customer_email
            || `noemail.${(customerPhone || effectiveBookingId || 'unknown').replace(/[^0-9a-zA-Z]/g, '')}@dr7-empire.local`

        signers.push({ name: signerName, email: signerEmail, phone: customerPhone, role: '1_guidatore' })

        // 2nd driver (if exists)
        if (booking?.booking_details?.second_driver) {
            const sd = booking.booking_details.second_driver
            const sdName = (sd.name && sd.surname)
                ? `${sd.name} ${sd.surname}`
                : sd.fullName || sd.full_name || [sd.nome, sd.cognome].filter(Boolean).join(' ') || ''
            const sdEmail = sd.email || ''
            const sdPhone = sd.phone || sd.telefono || ''

            if (sdName && (sdEmail || sdPhone)) {
                signers.push({ name: sdName, email: sdEmail, phone: sdPhone, role: '2_guidatore' })
                console.log(`[signature-init] 2nd driver found: ${sdName}`)
            }
        }

        // Garante (if exists)
        const garanteData = booking?.booking_details?.garante_veicolo
        console.log(`[signature-init] garante_veicolo data:`, JSON.stringify(garanteData || null))
        console.log(`[signature-init] cauzione_auto:`, booking?.booking_details?.cauzione_auto)

        if (garanteData) {
            if (garanteData.tipo === 'guidatore') {
                // Garante is the main driver — skip (already signing as 1st guidatore)
                console.log('[signature-init] Garante is the main driver — skipping separate request')
            } else {
                const gName = `${garanteData.nome || ''} ${garanteData.cognome || ''}`.trim()
                const gEmail = garanteData.email || ''
                const gPhone = garanteData.telefono || garanteData.phone || ''

                console.log(`[signature-init] Garante parsed: name="${gName}" email="${gEmail}" phone="${gPhone}" tipo="${garanteData.tipo}"`)

                if (gName && (gEmail || gPhone)) {
                    signers.push({ name: gName, email: gEmail, phone: gPhone, role: 'garante' })
                    console.log(`[signature-init] Garante added to signers: ${gName}`)
                } else {
                    console.warn(`[signature-init] Garante skipped — missing name or contact: name="${gName}" email="${gEmail}" phone="${gPhone}"`)
                }
            }
        } else {
            console.log('[signature-init] No garante_veicolo in booking_details')
        }

        // ─── Garanti / Fideiussori Solidali (max 3) ───────────────
        // 2026-05-29: aggiunge come signer ogni garante presente in
        // booking_details.guarantors[]. Ognuno riceve la sua signature
        // request indipendente (email o WhatsApp) sullo stesso contratto.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const fideiussori: any[] = Array.isArray((booking?.booking_details as any)?.guarantors)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ? (booking!.booking_details as any).guarantors
            : []
        for (let n = 1; n <= 3; n++) {
            const row = fideiussori.find(r => Number(r?.index) === n)
            if (!row) continue
            const fName = String(row[`garante_${n}_nome_cognome`] || '').trim()
            const fEmail = String(row[`garante_${n}_email`] || '').trim()
            const fPhone = String(row[`garante_${n}_telefono`] || '').trim()
            if (fName && (fEmail || fPhone)) {
                signers.push({ name: fName, email: fEmail, phone: fPhone, role: `fideiussore_${n}` })
                console.log(`[signature-init] Fideiussore ${n} added to signers: ${fName} (email="${fEmail}" phone="${fPhone}")`)
            } else {
                console.warn(`[signature-init] Fideiussore ${n} skipped — name+contact missing: name="${fName}" email="${fEmail}" phone="${fPhone}"`)
            }
        }

        // 2026-05-30: il link di firma parte SOLO via WhatsApp, quindi un
        // firmatario è "raggiungibile" solo se ha un NUMERO di telefono.
        // Rifiutiamo se NESSUN firmatario ha un telefono (così un contratto con
        // garante raggiungibile parte anche se il 1° guidatore non ha numero).
        const anyReachable = signers.some(s => !!(s.phone && String(s.phone).trim()))
        if (!anyReachable) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Nessun firmatario con numero di telefono — impossibile inviare il contratto via WhatsApp' }) }
        }

        console.log(`[signature-init] Creating ${signers.length} signing request(s) for contract ${contract.contract_number}${resign ? ' — RIFIRMA: nessun firmatario viene saltato' : ''}`)

        const tokenExpiresAt = new Date(scadenzaLinkFirma(invioCfg, Date.now(), ritiroMs))
        const ipAddress = event.headers['x-forwarded-for'] || event.headers['client-ip'] || 'unknown'
        const userAgent = event.headers['user-agent'] || 'unknown'
        const results: { name: string; role: string; sent: boolean }[] = []
        const stranieri: { phone: string; name: string }[] = []

        for (const signer of signers) {
            // Salta chi ha già firmato: non ricreare la richiesta né reinviare
            // il link. Così il garante che ha già firmato (es. Daniele) NON
            // viene ridisturbato a un rinvio contratto.
            //
            // 2026-08-09 (roadmap #19): il match e' per NOME soltanto. Prima
            // bastava il TELEFONO, ma due lead distinte possono condividere lo
            // stesso numero (caso reale: prenotazione admin fatta col numero di
            // un cliente): la seconda veniva marcata "ha già firmato" e non
            // riceveva MAI il suo link. Una firma sola valeva per due persone.
            // Il nome e' l'identita' del firmatario sul documento, quindi resta
            // il criterio corretto; il telefono e' solo un recapito.
            const sName = normName(signer.name)
            const alreadySigned = !!(sName && signedNames.has(sName))
            if (alreadySigned) {
                console.log(`[signature-init] ${signer.name} (${signer.role}) ha già firmato — skip reinvio`)
                results.push({ name: signer.name, role: signer.role, sent: true })
                continue
            }

            const token = nuovoTokenFirma()

            // Create signature request
            const { data: sigRequest, error: insertError } = await supabase
                .from('signature_requests')
                .insert({
                    contract_id: contract.id,
                    booking_id: effectiveBookingId,
                    token,
                    signer_name: signer.name,
                    signer_email: signer.email || signerEmail, // Fallback to main customer email
                    signer_phone: signer.phone,
                    status: 'pending',
                    token_expires_at: tokenExpiresAt.toISOString(),
                    original_pdf_hash: originalPdfHash
                })
                .select()
                .single()

            if (insertError) {
                console.error(`[signature-init] Failed to create request for ${signer.name}:`, insertError.message)
                results.push({ name: signer.name, role: signer.role, sent: false })
                continue
            }

            // 18/12/2026: chi ha inviato (cartella Inviati). Mai bloccante.
            await segnaMittente(supabase, event.headers, sigRequest.id)

            // Log audit
            await supabase.from('signature_audit_trail').insert({
                signature_request_id: sigRequest.id,
                event_type: 'request_created',
                event_description: `Richiesta di firma creata per ${signer.name} (${signer.role})`,
                ip_address: ipAddress,
                user_agent: userAgent,
                metadata: {
                    contract_id: contract.id,
                    contract_number: contract.contract_number,
                    signer_role: signer.role,
                    token_expires_at: tokenExpiresAt.toISOString(),
                    original_pdf_hash: originalPdfHash
                }
            })

            // Send WhatsApp signing link
            // 2026-05-30: link di firma SOLO via WhatsApp (Green API). Nessun
            // fallback email, per scelta della direzione — anche se il firmatario
            // non ha WhatsApp, NON gli si invia nulla via email.
            const signingUrl = `${SIGNING_BASE_URL}/f/${token}`
            const sent = await sendWhatsAppSigningLink(
                signer.phone,
                signer.name,
                contract.contract_number || '',
                signingUrl
            )

            if (sent) {
                await supabase.from('signature_audit_trail').insert({
                    signature_request_id: sigRequest.id,
                    event_type: 'link_sent',
                    event_description: `Link di firma inviato a ${signer.name} (${signer.role}) via WhatsApp`,
                    metadata: { signing_url: signingUrl, channel: 'whatsapp', signer_role: signer.role }
                })
            }

            results.push({ name: signer.name, role: signer.role, sent })
            if (sent && langFromPhone(signer.phone, 'en') !== 'it') stranieri.push({ phone: signer.phone, name: signer.name })
        }

        // Copia di cortesia tradotta per chi ha un prefisso non italiano
        // (02/10/2026). Background: la traduzione dura minuti. Non blocca mai
        // la firma: se la chiamata fallisce il link e' comunque partito.
        if (stranieri.length > 0 && contract.id && process.env.ADMIN_API_TOKEN) {
            try {
                await fetch(`${process.env.URL || 'https://platform.dr7ai.com'}/.netlify/functions/contratto-cortesia-background`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.ADMIN_API_TOKEN}` },
                    body: JSON.stringify({ contractId: contract.id, destinatari: stranieri }),
                })
            } catch (e) {
                console.warn('[signature-init] copia di cortesia non avviata:', (e as Error).message)
            }
        }

        const allSent = results.every(r => r.sent)
        const sentCount = results.filter(r => r.sent).length
        const failedNames = results.filter(r => !r.sent).map(r => r.name)

        if (sentCount === 0) {
            return {
                statusCode: 500,
                body: JSON.stringify({ error: 'Impossibile inviare i link di firma via WhatsApp. Verifica i numeri di telefono dei firmatari.' })
            }
        }

        // Link partito: un invio programmato ancora in attesa non serve piu'
        // (es. l'operatore ha premuto Rinvia contratto prima dell'orario).
        if (programmaBookingId) {
            const { error: chiudiErr } = await supabase
                .from('contratti_invio_programmato')
                .update({ stato: 'inviato', aggiornato_at: new Date().toISOString() })
                .eq('booking_id', programmaBookingId)
                .eq('stato', 'programmato')
            if (chiudiErr) console.warn('[signature-init] chiusura programmazione:', chiudiErr.message)
        }

        return {
            statusCode: 200,
            body: JSON.stringify({
                success: true,
                message: allSent
                    ? `Link di firma inviato a ${sentCount} firmatari via WhatsApp`
                    : `Link inviato a ${sentCount}/${results.length} firmatari. Non inviato a: ${failedNames.join(', ')}`,
                signers: results
            })
        }
    } catch (error: any) {
        console.error('Error in signature-init:', error)
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'Errore nella creazione della richiesta di firma', details: error.message })
        }
    }
}
