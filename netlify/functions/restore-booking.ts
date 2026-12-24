import { getCorsOrigin } from './cors-headers'
import { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { requireAuth } from './require-auth'

// 24/12/2026 (direzione): "Ripristina" dallo storico attivita'. Annulla
// l'eliminazione di una prenotazione: rimette lo stato che aveva prima e le
// cauzioni che l'eliminazione aveva tolto (fotografia salvata da delete-booking).
// Se nel frattempo il veicolo e' stato prenotato sulle stesse date, si ferma e
// dice da chi (si puo' forzare con force: true).

const ANNULLATI = ['cancelled', 'annullata', 'canceled']

export const handler: Handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': getCorsOrigin(event.headers.origin),
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Content-Type': 'application/json',
  }
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers, body: 'Method Not Allowed' }

  const { user: authUser, error: authErr } = await requireAuth(event)
  if (authErr) return authErr

  const rispondi = (statusCode: number, body: Record<string, unknown>) =>
    ({ statusCode, headers, body: JSON.stringify(body) })

  try {
    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!supabaseUrl || !supabaseServiceKey) return rispondi(500, { error: 'Configurazione mancante' })
    const supabase = createClient(supabaseUrl, supabaseServiceKey)

    const { bookingId, force } = JSON.parse(event.body || '{}')
    if (!bookingId) return rispondi(400, { error: 'Manca la prenotazione' })

    const { data: b, error: bErr } = await supabase
      .from('bookings')
      .select('id, status, vehicle_id, vehicle_name, pickup_date, dropoff_date, customer_name, booking_details')
      .eq('id', bookingId)
      .maybeSingle()
    if (bErr) return rispondi(500, { error: bErr.message })
    if (!b) return rispondi(404, { error: 'Prenotazione non trovata' })
    if (!ANNULLATI.includes(String(b.status || '').toLowerCase())) {
      return rispondi(400, { error: 'La prenotazione non e\' eliminata: e\' gia\' attiva' })
    }

    const det = (b.booking_details && typeof b.booking_details === 'object') ? { ...b.booking_details } : {} as Record<string, any>
    const foto = det.eliminazione || null
    const statoPrima = String(foto?.stato_prima || 'confirmed')
    const statoNuovo = ANNULLATI.includes(statoPrima.toLowerCase()) ? 'confirmed' : statoPrima

    // Veicolo gia' preso sulle stesse date?
    if (!force && b.vehicle_id && b.pickup_date && b.dropoff_date) {
      const { data: conflitti } = await supabase
        .from('bookings')
        .select('id, customer_name, pickup_date, dropoff_date, status')
        .eq('vehicle_id', b.vehicle_id)
        .neq('id', b.id)
        .lt('pickup_date', b.dropoff_date)
        .gt('dropoff_date', b.pickup_date)
        .not('status', 'in', '(cancelled,annullata,canceled)')
        .limit(5)
      if (conflitti && conflitti.length > 0) {
        return rispondi(409, {
          error: 'Il veicolo e\' gia\' prenotato in quelle date',
          conflitti,
        })
      }
    }

    const ripristini = Array.isArray(det.ripristini) ? det.ripristini : []
    ripristini.push({ at: new Date().toISOString(), da: authUser?.email || null, stato: statoNuovo, eliminazione: foto })
    delete det.eliminazione
    det.ripristini = ripristini

    const { data: aggiornata, error: upErr } = await supabase
      .from('bookings')
      .update({ status: statoNuovo, booking_details: det })
      .eq('id', b.id)
      .select('id, status')
      .maybeSingle()
    if (upErr || !aggiornata) return rispondi(500, { error: upErr?.message || 'Ripristino non riuscito' })

    // Cauzioni tolte dall'eliminazione: tornano (stesso id, se non ci sono gia').
    let cauzioniRipristinate = 0
    const cauz = Array.isArray(foto?.cauzioni_eliminate) ? foto.cauzioni_eliminate : []
    for (const c of cauz) {
      if (!c?.id) continue
      const { data: esiste } = await supabase.from('cauzioni').select('id').eq('id', c.id).maybeSingle()
      if (esiste) continue
      const { error: insErr } = await supabase.from('cauzioni').insert({ ...c, updated_at: new Date().toISOString() })
      if (insErr) console.warn('[restore-booking] cauzione non ripristinata', c.id, insErr.message)
      else cauzioniRipristinate++
    }

    return rispondi(200, {
      ok: true,
      stato: statoNuovo,
      cauzioniRipristinate,
      senzaFotografia: !foto,
    })
  } catch (e) {
    return rispondi(500, { error: (e as Error).message })
  }
}
