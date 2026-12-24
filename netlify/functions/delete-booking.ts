import { getCorsOrigin } from './cors-headers'
import { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { requireAuth } from './require-auth'

export const handler: Handler = async (event) => {
    // CORS headers
    const headers = {
        'Access-Control-Allow-Origin': getCorsOrigin(event.headers.origin),
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Content-Type': 'application/json'
    }

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 200, headers, body: '' }
    }

    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, headers, body: 'Method Not Allowed' }
    }

    const { user: authUser, error: authErr } = await requireAuth(event)
    if (authErr) return authErr

    try {
        const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

        // Check env vars inside handler to return proper error instead of 502 crash
        if (!supabaseUrl || !supabaseServiceKey) {
            console.error('[delete-booking] Missing environment variables:', {
                hasUrl: !!supabaseUrl,
                hasKey: !!supabaseServiceKey
            })
            return {
                statusCode: 500,
                headers,
                body: JSON.stringify({
                    error: 'Configuration Error: Missing backend environment variables. Check Netlify settings.'
                })
            }
        }

        const supabase = createClient(supabaseUrl, supabaseServiceKey)

        const { bookingId } = JSON.parse(event.body || '{}')

        if (!bookingId) {
            return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing bookingId' }) }
        }

        console.log(`[delete-booking] Attempting to delete booking: ${bookingId}`)

        // 24/12/2026: fotografia per "Ripristina" (storico attivita'): stato
        // prima dell'eliminazione e cauzioni tolte, cosi' si puo' tornare indietro.
        const { data: primaRow } = await supabase
            .from('bookings')
            .select('status, booking_details')
            .eq('id', bookingId)
            .maybeSingle()
        // Le cauzioni vanno lette PRIMA: il trigger sul cambio di stato ne
        // cancella gia' una parte appena la prenotazione passa ad annullata.
        const { data: cauzioniPrima } = await supabase
            .from('cauzioni')
            .select('*')
            .eq('riferimento_contratto_id', bookingId)

        // Soft delete: mark as cancelled (preserves booking, contracts, fatture).
        // Aggiungiamo `.select(...)` per CONFERMARE che la riga e' davvero
        // passata a 'cancelled'. Prima il chiamante riceveva "success" anche
        // se la update colpiva 0 righe (RLS/constraint silenzioso), e la
        // pagina mostrava ancora "CONFERMATA".
        const { data: updatedRow, error } = await supabase
            .from('bookings')
            .update({ status: 'cancelled' })
            .eq('id', bookingId)
            .select('id, status, customer_name, customer_email, customer_phone, vehicle_name, pickup_date, dropoff_date')
            .maybeSingle()
        if (!error && !updatedRow) {
            console.error(`[delete-booking] update returned no row for ${bookingId}`)
            return {
                statusCode: 404,
                headers,
                body: JSON.stringify({ error: 'Prenotazione non trovata o gia\' annullata' })
            }
        }

        // Cancel any active signature_requests for this booking so the
        // 30-min reminder cron stops chasing the customer with "Firma il
        // contratto" messages for a rental that no longer exists.
        const { error: sigErr } = await supabase
            .from('signature_requests')
            .update({ status: 'cancelled', updated_at: new Date().toISOString() })
            .eq('booking_id', bookingId)
            .in('status', ['pending', 'otp_sent', 'otp_verified'])
        if (sigErr) {
            console.warn('[delete-booking] Signature request cleanup warning:', sigErr.message)
        } else {
            console.log(`[delete-booking] Cancelled pending signature requests for booking ${bookingId}`)
        }

        // Restore any buono sconto linked to this booking
        const { error: buonoError } = await supabase
            .from('referral_discount_codes')
            .update({ used: false, used_at: null, booking_id: null })
            .eq('booking_id', bookingId)
        if (buonoError) console.warn('[delete-booking] Buono restore warning:', buonoError.message)

        // Drop ALL cauzioni linked to this booking. Deleting a booking is
        // a destructive admin action; the associated cauzione must follow
        // (otherwise it dangles in the Cauzioni tab pointing at a deleted
        // rental). Matches the unconditional-delete pattern already used
        // by CarWashBookingsTab and MechanicalBookingTab. Deleted rows
        // are logged so the admin can recover the values from the
        // function logs if needed.
        // 24/12/2026 (Dessi'): una cauzione con pre-autorizzazione Nexi NON si
        // cancella: i soldi restano bloccati sulla carta del cliente e serve
        // la riga per sbloccarli o spostarli su un'altra prenotazione.
        const { data: deletedCauzioni, error: cauzErr } = await supabase
            .from('cauzioni')
            .delete()
            .eq('riferimento_contratto_id', bookingId)
            .is('nexi_operation_id', null)
            .is('nexi_order_id', null)
            .select('*')
        if (primaRow && updatedRow) {
            const { data: rimaste } = await supabase
                .from('cauzioni')
                .select('id')
                .eq('riferimento_contratto_id', bookingId)
            const idRimasti = new Set((rimaste || []).map((r: { id: string }) => r.id))
            const tolte = (cauzioniPrima || []).filter((c: { id: string }) => !idRimasti.has(c.id))
            const det = (primaRow.booking_details && typeof primaRow.booking_details === 'object') ? primaRow.booking_details : {}
            const { error: snapErr } = await supabase
                .from('bookings')
                .update({
                    booking_details: {
                        ...det,
                        eliminazione: {
                            at: new Date().toISOString(),
                            da: authUser?.email || null,
                            stato_prima: primaRow.status || 'confirmed',
                            cauzioni_eliminate: tolte,
                        },
                    },
                })
                .eq('id', bookingId)
            if (snapErr) console.warn('[delete-booking] Snapshot ripristino warning:', snapErr.message)
        }
        if (cauzErr) {
            console.warn('[delete-booking] Cauzioni cleanup warning:', cauzErr.message)
        } else if (deletedCauzioni && deletedCauzioni.length > 0) {
            console.log(`[delete-booking] Removed ${deletedCauzioni.length} cauzione(i) linked to booking ${bookingId}:`, deletedCauzioni.map(c => `${c.id} (${c.stato}, EUR ${c.importo})`).join(', '))
        }

        if (error) {
            console.error('[delete-booking] Supabase error:', error)
            return {
                statusCode: 500,
                headers,
                body: JSON.stringify({ error: `Database error: ${error.message}` })
            }
        }

        return {
            statusCode: 200,
            headers,
            body: JSON.stringify({ message: 'Booking deleted successfully', booking: updatedRow })
        }
    } catch (error: any) {
        console.error('[delete-booking] Server error:', error)
        return {
            statusCode: 500,
            headers,
            body: JSON.stringify({ error: `Server error: ${error.message}` })
        }
    }
}
