import { Handler } from '@netlify/functions'
import { scadenzaGiorniLavorativi } from './utils/giorniLavorativi'
import { createClient } from '@supabase/supabase-js'

const supabaseUrl = process.env.VITE_SUPABASE_URL!
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!
const supabase = createClient(supabaseUrl, supabaseServiceKey)

interface SyncCauzioneRequest {
    bookingId: string
    customerId: string
    vehicleId: string
    returnDate: string // dropoff_date
    depositAmount: number
    paymentMethod: 'bonifico' | 'carta' | 'preautorizzazione'
    depositPaid: boolean
    depositStatus?: 'da_incassare' | 'incassata'
    // Optional guest fallbacks: when admin creates a booking without
    // picking a registered customer, customerId is null. We resolve
    // cliente_id from these instead so the cauzione still lands.
    guestEmail?: string
    guestPhone?: string
    guestName?: string
}

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return {
            statusCode: 405,
            body: JSON.stringify({ error: 'Method not allowed' })
        }
    }

    try {
        const request: SyncCauzioneRequest = JSON.parse(event.body || '{}')
        const { bookingId, vehicleId: rawVehicleId, returnDate, depositAmount, paymentMethod, depositPaid, depositStatus } = request
        let { customerId } = request
        let vehicleId = rawVehicleId

        console.log('🔄 Syncing cauzione for booking:', bookingId)

        // Validate required fields (customerId and vehicleId only required for new cauzioni)
        if (!bookingId || !returnDate) {
            return {
                statusCode: 400,
                body: JSON.stringify({ error: 'Missing required fields: bookingId and returnDate are required' })
            }
        }

        // Self-heal: if the caller couldn't supply customerId / vehicleId
        // (e.g. booking saved without picking a registered customer), pull
        // them from the booking row itself, then fall back to a customers
        // lookup by email/phone. cliente_id is NOT NULL in cauzioni so we
        // need SOME id to insert; only error out if every avenue fails.
        if (!customerId || !vehicleId) {
            const { data: bookingRow } = await supabase
                .from('bookings')
                .select('user_id, vehicle_id, customer_email, customer_phone, booking_details')
                .eq('id', bookingId)
                .maybeSingle()
            if (bookingRow) {
                if (!customerId) {
                    customerId = bookingRow.user_id
                        || bookingRow.booking_details?.customer?.id
                        || bookingRow.booking_details?.customer_id
                        || ''
                }
                if (!vehicleId) {
                    vehicleId = bookingRow.vehicle_id || ''
                }
                // 2026-10-05: niente piu' ricerca del cliente per email o
                // telefono. Un'email vuota trovava il primo cliente senza
                // email e la cauzione di Matteo Stara e' finita intestata a
                // un estraneo (richiesta IBAN partita a lui). Il cliente
                // arriva SOLO dalla prenotazione; se manca, la cauzione non
                // si crea e il gestionale mostra l'errore.
            }
        }

        // 27/10/2026: cauzioni.cliente_id punta a customers_extended.id. Le
        // prenotazioni dal sito portano invece l'id dell'ACCOUNT (auth.users):
        // l'inserimento falliva con "cauzioni_cliente_id_fkey" (Runchina,
        // Macan). Si passa dall'account alla sua scheda, solo per id — mai per
        // email o telefono (caso Stara).
        if (customerId) {
            const { data: scheda } = await supabase
                .from('customers_extended')
                .select('id')
                .eq('id', customerId)
                .maybeSingle()
            if (!scheda) {
                const { data: perAccount } = await supabase
                    .from('customers_extended')
                    .select('id')
                    .eq('user_id', customerId)
                    .order('created_at', { ascending: true })
                    .limit(1)
                if (perAccount && perAccount[0]?.id) {
                    console.log(`[cauzione] account ${customerId} -> scheda ${perAccount[0].id}`)
                    customerId = perAccount[0].id
                }
            }
        }

        // 19/12/2026 (direzione): fondo cauzione del cliente. Se ha gia' versato
        // 2000 e la nuova auto ne chiede 5000, la cauzione di questa prenotazione
        // e' di 3000 (non 7000); se il fondo basta, non ne serve una.
        // La regola e' nel database (dr7_cauzione_fondo_applica, mig.
        // 20261219_fondo_cauzione): prima della migrazione la chiamata fallisce
        // e tutto resta come prima.
        const richiestaTotale = Number(depositAmount) || 0
        let fondo = 0
        if (richiestaTotale > 0) {
            const { data: fondoRes, error: fondoErr } = await supabase.rpc('dr7_cauzione_fondo_applica', {
                p_booking_id: bookingId,
                p_cliente_id: customerId || null,
            })
            if (fondoErr) {
                console.warn('[cauzione] fondo non calcolato:', fondoErr.message)
            } else if (Number(fondoRes) > 0) {
                fondo = Math.min(richiestaTotale, Math.round(Number(fondoRes) * 100) / 100)
            }
        }
        if (fondo > 0 && fondo >= richiestaTotale) {
            console.log(`💰 Cauzione coperta dal fondo del cliente: ${fondo}`)
            return {
                statusCode: 200,
                body: JSON.stringify({
                    message: 'Cauzione coperta dal fondo del cliente',
                    action: 'covered',
                    richiesta: richiestaTotale,
                    fondo,
                    daVersare: 0,
                })
            }
        }
        const depositoDaVersare = fondo > 0 ? Math.round((richiestaTotale - fondo) * 100) / 100 : depositAmount

        // If deposit amount is 0 or not provided, delete any existing cauzione
        if (!depositAmount || depositAmount <= 0) {
            console.log('💰 No deposit required, deleting any existing cauzione')

            const { error: deleteError } = await supabase
                .from('cauzioni')
                .delete()
                .eq('riferimento_contratto_id', bookingId)

            if (deleteError) {
                console.error('Error deleting cauzione:', deleteError)
            }

            return {
                statusCode: 200,
                body: JSON.stringify({
                    message: 'No deposit required',
                    action: 'deleted'
                })
            }
        }

        // Check if cauzione already exists for this booking
        let existingCauzione: any = null
        let fetchError: any = null

        // First try matching by booking ID
        // 19/12/2026: una prenotazione puo' avere anche la parte "rimasta a
        // fondo" di una cauzione divisa: si prende la cauzione originale (la
        // prima), non maybeSingle che con due righe va in errore.
        const { data: byBookingRows, error: byBookingErr } = await supabase
            .from('cauzioni')
            .select('*')
            .eq('riferimento_contratto_id', bookingId)
            .order('created_at', { ascending: true })
            .limit(1)
        const byBooking = (byBookingRows || [])[0] || null

        if (byBookingErr && byBookingErr.code !== 'PGRST116') {
            console.error('Error fetching cauzione by booking:', byBookingErr)
        }

        existingCauzione = byBooking

        // If not found by booking, try matching by customer ID (cauzioni follow the client)
        // 19/12/2026: con un fondo, le cauzioni del cliente le gestisce gia'
        // dr7_cauzione_fondo_applica: non si riaggancia una cauzione vecchia.
        if (!existingCauzione && customerId && fondo === 0) {
            const { data: byCustomer, error: byCustomerErr } = await supabase
                .from('cauzioni')
                .select('*')
                .eq('cliente_id', customerId)
                .not('stato', 'in', '("Restituita","Sbloccata")')
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle()

            if (byCustomerErr && byCustomerErr.code !== 'PGRST116') {
                console.error('Error fetching cauzione by customer:', byCustomerErr)
            }

            // 2026-10-05: la cauzione del cliente si riaggancia SOLO se la sua
            // prenotazione e' chiusa (il cliente la lascia per il noleggio
            // successivo). Se e' ancora di una prenotazione aperta, prenderla
            // la toglieva a quella prenotazione e la nuova restava senza
            // cauzione: si crea invece una cauzione nuova.
            let liberaDaRiagganciare = !!byCustomer
            if (byCustomer?.riferimento_contratto_id && byCustomer.riferimento_contratto_id !== bookingId) {
                const { data: altraPrenotazione } = await supabase
                    .from('bookings')
                    .select('status')
                    .eq('id', byCustomer.riferimento_contratto_id)
                    .maybeSingle()
                const statoAltra = String(altraPrenotazione?.status || '').toLowerCase()
                const chiusa = !altraPrenotazione || ['completed', 'completata', 'cancelled', 'annullata'].includes(statoAltra)
                if (!chiusa) {
                    liberaDaRiagganciare = false
                    console.log(`📌 Cauzione ${byCustomer.id} resta alla prenotazione ${byCustomer.riferimento_contratto_id} (${statoAltra}): ne creo una nuova`)
                }
            }

            if (byCustomer && liberaDaRiagganciare) {
                existingCauzione = byCustomer
                console.log(`📌 Found cauzione by cliente_id instead of bookingId: ${byCustomer.id}`)
            }
        }

        fetchError = null // handled above

        // Map booking payment_method (free-form admin label) → cauzioni.metodo
        // (DB CHECK constraint: only 'bonifico' | 'carta' | 'preautorizzazione').
        // Anything not recognized falls through to 'preautorizzazione', which
        // is the default for card-based deposits.
        function mapToCauzioneMetodo(raw: string | undefined): 'bonifico' | 'carta' | 'preautorizzazione' {
            const s = (raw || '').toLowerCase().trim()
            if (!s) return 'preautorizzazione'
            if (s === 'preautorizzazione' || s === 'preauth' || s === 'pre-auth') return 'preautorizzazione'
            if (s.includes('bonifico') || s.includes('bank_transfer') || s.includes('bank transfer')) return 'bonifico'
            // Cash, wallet, paypal, nexi pay-by-link, "carta di credito", etc.
            // all map to 'carta' — the row is recoverable; admin can change
            // metodo from CauzioniTab if it matters.
            return 'carta'
        }
        const cauzioneMetodo = mapToCauzioneMetodo(paymentMethod)

        // 2026-08-10 BUG CAUZIONI (direzione): la scadenza risultava sempre
        // ANTICIPATA. Il calcolo precedente aveva due difetti:
        //   non escludeva i FESTIVI — Natale, Ferragosto, Pasqua e gli altri
        //   venivano contati come giorni lavorativi, quindi nei periodi di
        //   festa la scadenza cadeva fino a 4 giorni prima del dovuto.
        // In piu' usava toISOString(), che in Europe/Rome puo' retrocedere di
        // un giorno rispetto alla data locale.
        // Regola corretta: 14 giorni lavorativi (lun-ven, FESTIVI ESCLUSI), a
        // partire dal primo lavorativo DOPO la restituzione — se l'auto torna
        // venerdi', il giorno 1 e' il lunedi'. Il 14 e' voluto (commit
        // 219f636c), confermato dalla direzione il 12/08.
        // 2026-08-24: i giorni e la modalita' arrivano da `cauzioni_config`
        // (Centralina Pro > Cauzioni), non piu' scritti in duro qui. Prima
        // questo codice imponeva 14 lavorativi mentre il trigger DB sommava
        // giorni di CALENDARIO presi dalla stessa tabella: due regole in
        // disaccordo sulla stessa colonna, vinceva chi scriveva per ultimo.
        // Se la config non e' leggibile si resta su 14 lavorativi (regola
        // confermata dalla direzione il 12/08).
        let giorniScadenza = 14
        let modalitaScadenza: 'lavorativi' | 'calendario' = 'lavorativi'
        try {
            const { data: cfgRow } = await supabase
                .from('cauzioni_config')
                .select('giorni_restituzione_default, modalita_calcolo')
                .eq('id', 'main')
                .maybeSingle()
            const g = Number(cfgRow?.giorni_restituzione_default)
            if (Number.isFinite(g) && g >= 1) giorniScadenza = g
            if (cfgRow?.modalita_calcolo === 'calendario') modalitaScadenza = 'calendario'
        } catch (e) {
            console.warn('⚠️ cauzioni_config non leggibile, uso 14 giorni lavorativi:', e)
        }

        let scadenzaDate: string
        if (modalitaScadenza === 'calendario') {
            const [yy, mm, gg] = String(returnDate).slice(0, 10).split('-').map(Number)
            const d = new Date(yy, (mm || 1) - 1, gg || 1)
            d.setDate(d.getDate() + giorniScadenza)
            scadenzaDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        } else {
            scadenzaDate = scadenzaGiorniLavorativi(returnDate, giorniScadenza)
        }
        console.log(`📅 Calculated scadenza: ${scadenzaDate} (${giorniScadenza} giorni ${modalitaScadenza}, dopo ${returnDate})`)

        const cauzioneData: Record<string, any> = {
            cliente_id: customerId,
            veicolo_id: vehicleId,
            riferimento_contratto_id: bookingId,
            data_restituzione_veicolo: returnDate,
            importo: depositoDaVersare,
            metodo: cauzioneMetodo,
            scadenza_cauzione: scadenzaDate,
            // Set data_incasso when deposit is marked as collected
            data_incasso: depositStatus === 'incassata' ? new Date().toISOString() : null,
        }

        if (existingCauzione) {
            // Update existing cauzione — only update return date and amount, don't reset incasso status
            console.log('📝 Updating existing cauzione:', existingCauzione.id)

            const updateData: Record<string, any> = {
                data_restituzione_veicolo: returnDate,
                scadenza_cauzione: scadenzaDate,
                riferimento_contratto_id: bookingId,
                updated_at: new Date().toISOString(),
            }
            // Only update these if explicitly provided
            // 2026-10-05: chi ha versato la cauzione puo' non essere chi ha
            // prenotato (es. GLE 63 di Matteo Stara, cauzione pagata da
            // Nicola Mossa). Se la cauzione ha gia' un intestatario, salvare
            // la prenotazione non lo sovrascrive piu'.
            if (customerId && !existingCauzione.cliente_id) updateData.cliente_id = customerId
            if (vehicleId) updateData.veicolo_id = vehicleId
            // 19/12/2026: con il fondo, solo la differenza; un'integrazione gia'
            // versata tiene l'importo versato.
            const giaVersata = (() => {
                const c = existingCauzione
                if (['Restituita', 'Sbloccata', 'Danno'].includes(c.stato)) return false
                if (c.stato === 'Bloccata') return !c.data_incasso
                if (c.stato === 'Incassata') return true
                if (c.metodo === 'preautorizzazione' && c.nexi_transaction_id) return true
                return !!c.data_incasso
            })()
            if (depositAmount > 0 && !(fondo > 0 && giaVersata)) updateData.importo = depositoDaVersare
            if (paymentMethod) updateData.metodo = cauzioneMetodo
            // Only update data_incasso if explicitly setting to incassata, never reset an existing incasso
            if (depositStatus === 'incassata' && !existingCauzione.data_incasso) {
                updateData.data_incasso = new Date().toISOString()
            }

            const { data: updatedCauzione, error: updateError } = await supabase
                .from('cauzioni')
                .update(updateData)
                .eq('id', existingCauzione.id)
                .select()
                .single()

            if (updateError) {
                console.error('Error updating cauzione:', updateError)
                throw new Error(`Failed to update cauzione: ${updateError.message}`)
            }

            console.log('✅ Cauzione updated successfully:', updatedCauzione.id)

            if (fondo > 0) await supabase.rpc('dr7_cauzione_fondo_applica', { p_booking_id: bookingId, p_cliente_id: customerId || null })
            return {
                statusCode: 200,
                body: JSON.stringify({
                    message: 'Cauzione updated successfully',
                    action: 'updated',
                    cauzione: updatedCauzione,
                    richiesta: richiestaTotale,
                    fondo,
                    daVersare: depositoDaVersare,
                })
            }
        } else {
            // Create new cauzione — customerId and vehicleId are required
            if (!customerId || !vehicleId) {
                return {
                    statusCode: 400,
                    body: JSON.stringify({
                        error: !customerId && !vehicleId
                            ? 'Cliente e veicolo non identificati per la cauzione (controlla che la prenotazione abbia customer_id e vehicle_id)'
                            : !customerId
                                ? 'Cliente non identificato per la cauzione (lead senza customer_id; aggiungi email o telefono al cliente)'
                                : 'Veicolo non identificato per la cauzione',
                        debug: { customerId, vehicleId, bookingId }
                    })
                }
            }
            console.log('➕ Creating new cauzione for booking:', bookingId)

            const { data: newCauzione, error: insertError } = await supabase
                .from('cauzioni')
                .insert([cauzioneData])
                .select()
                .single()

            if (insertError) {
                console.error('Error creating cauzione:', insertError)
                throw new Error(`Failed to create cauzione: ${insertError.message}`)
            }

            console.log('✅ Cauzione created successfully:', newCauzione.id)

            if (fondo > 0) await supabase.rpc('dr7_cauzione_fondo_applica', { p_booking_id: bookingId, p_cliente_id: customerId || null })
            return {
                statusCode: 200,
                body: JSON.stringify({
                    message: 'Cauzione created successfully',
                    action: 'created',
                    cauzione: newCauzione,
                    richiesta: richiestaTotale,
                    fondo,
                    daVersare: depositoDaVersare,
                })
            }
        }

    } catch (error: any) {
        console.error('❌ Error in sync-booking-cauzione:', error)
        return {
            statusCode: 500,
            body: JSON.stringify({
                error: error.message || 'Internal server error',
                details: error.toString()
            })
        }
    }
}
