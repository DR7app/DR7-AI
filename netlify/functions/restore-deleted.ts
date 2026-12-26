import { getCorsOrigin } from './cors-headers'
import { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { requireAuth } from './require-auth'

// 26/12/2026 (direzione): "Ripristina" per qualunque riga eliminata. La copia
// l'ha salvata il trigger trg_cestino in elementi_eliminati. Si rimette la
// riga con lo stesso id, insieme a quelle eliminate nella stessa operazione
// (stesso gruppo: per esempio la fattura e il contratto di una prenotazione).
// Le schede cliente hanno il loro ripristino (restore-customer).

const TABELLE_OK = new Set([
  'bookings','fatture','contracts','cauzioni','preventivi','noleggio_preventivi','noleggio_catalog',
  'noleggio_tour_departures','fornitore_documents','fornitore_categorie','fornitori',
  'system_messages','system_message_variables','report_spese','straordinari_decisioni',
  'vehicle_maintenance_log','operatori_orari','investitori','investitori_versamenti','acconti_giornalieri',
  'acconti_ricorrenti','inv_articoli','customer_documents','car_wash_services','movimenti_aerei',
  'wallet_crediti_vincolati','ticket_recipients','tickets','prevendite','prevendite_clienti','promozioni',
  'signature_requests','immondizia_calendario','booking_rate_piani','report_overrides',
  'dr7_club_rettifiche_spesa','discount_codes','vehicles','admins','operatori_persone',
])

interface Copia { id: string; tipo: string; entity_id: string | null; dati: Record<string, unknown>; gruppo: number | null; ripristinato_il: string | null }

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
    const db = createClient(supabaseUrl, supabaseServiceKey)

    const { cestinoId, azione, cerca } = JSON.parse(event.body || '{}')

    // Elenco del cestino (ultimi 90 giorni, piu' recenti prima).
    if (azione === 'elenco') {
      const da = new Date(Date.now() - 90 * 86400000).toISOString()
      let q = db.from('elementi_eliminati')
        .select('id, tipo, entity_id, etichetta, eliminato_da, eliminato_il, ripristinato_il, ripristinato_da')
        .gte('eliminato_il', da)
        .order('eliminato_il', { ascending: false })
        .limit(500)
      const testo = String(cerca || '').trim()
      if (testo) q = q.or(`etichetta.ilike.%${testo.replace(/[%,()]/g, ' ')}%,eliminato_da.ilike.%${testo.replace(/[%,()]/g, ' ')}%`)
      const { data, error } = await q
      if (error) return rispondi(500, { error: error.message })
      return rispondi(200, { elementi: data || [] })
    }

    if (!cestinoId) return rispondi(400, { error: 'Manca l\'elemento da ripristinare' })

    const { data: prima, error: e1 } = await db.from('elementi_eliminati').select('*').eq('id', cestinoId).maybeSingle()
    if (e1) return rispondi(500, { error: e1.message })
    const copia = prima as Copia | null
    if (!copia) return rispondi(404, { error: 'Elemento non trovato nel cestino' })
    if (copia.ripristinato_il) return rispondi(409, { error: 'Gia\' ripristinato' })
    if (copia.tipo === 'cliente') return rispondi(400, { error: 'Per i clienti usa Ripristina sulla riga "Cliente eliminato"' })
    if (!TABELLE_OK.has(copia.tipo)) return rispondi(400, { error: 'Questo tipo di elemento non si ripristina da qui' })

    // Tutte le righe eliminate nella stessa operazione, ancora da ripristinare.
    let gruppo: Copia[] = [copia]
    if (copia.gruppo != null) {
      const { data } = await db.from('elementi_eliminati').select('*')
        .eq('gruppo', copia.gruppo).is('ripristinato_il', null)
        .order('eliminato_il', { ascending: true })
      gruppo = ((data || []) as Copia[]).filter(c => TABELLE_OK.has(c.tipo))
      if (!gruppo.some(c => c.id === copia.id)) gruppo.unshift(copia)
    }

    // Prima la riga scelta, poi le altre; chi fallisce per un collegamento
    // mancante si riprova al giro dopo (la riga "madre" va rimessa prima).
    let daFare = [copia, ...gruppo.filter(c => c.id !== copia.id)]
    const fatte: Copia[] = []
    const errori: Record<string, string> = {}
    for (let giro = 0; giro < 4 && daFare.length > 0; giro++) {
      const resto: Copia[] = []
      for (const c of daFare) {
        const { error } = await db.from(c.tipo).insert(c.dati)
        if (!error || error.code === '23505') { fatte.push(c); delete errori[c.id] }
        else { resto.push(c); errori[c.id] = error.message }
      }
      if (resto.length === daFare.length) break
      daFare = resto
    }

    if (!fatte.some(c => c.id === copia.id)) {
      return rispondi(500, { error: 'Ripristino non riuscito: ' + (errori[copia.id] || 'errore sconosciuto') })
    }

    await db.from('elementi_eliminati')
      .update({ ripristinato_il: new Date().toISOString(), ripristinato_da: authUser?.email || null })
      .in('id', fatte.map(c => c.id))

    return rispondi(200, {
      ok: true,
      tipo: copia.tipo,
      ripristinati: fatte.length,
      nonRipristinati: daFare.filter(c => !fatte.includes(c)).map(c => ({ tipo: c.tipo, errore: errori[c.id] })),
    })
  } catch (e) {
    return rispondi(500, { error: (e as Error).message })
  }
}
