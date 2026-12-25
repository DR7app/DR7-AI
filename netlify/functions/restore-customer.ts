import { getCorsOrigin } from './cors-headers'
import { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { requireAuth } from './require-auth'

// 25/12/2026 (direzione): "Ripristina" dallo storico attivita' per un cliente
// eliminato. Rimette la scheda com'era (stesso id) dalla copia salvata da
// manage-customer in elementi_eliminati, con i messaggi di compleanno e il
// collegamento alle sue cauzioni. Prenotazioni e wallet non erano stati toccati.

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

    const { customerId } = JSON.parse(event.body || '{}')
    if (!customerId) return rispondi(400, { error: 'Manca il cliente' })

    const { data: esiste } = await db.from('customers_extended').select('id').eq('id', customerId).maybeSingle()
    if (esiste) return rispondi(409, { error: 'Il cliente e\' gia\' presente: niente da ripristinare' })

    const { data: copie, error: cErr } = await db
      .from('elementi_eliminati')
      .select('id, dati')
      .eq('tipo', 'cliente')
      .eq('entity_id', customerId)
      .is('ripristinato_il', null)
      .order('eliminato_il', { ascending: false })
      .limit(1)
    if (cErr) return rispondi(500, { error: cErr.message })
    const copia = copie?.[0]
    if (!copia?.dati?.cliente) {
      return rispondi(404, { error: 'Nessuna copia salvata per questo cliente (eliminato prima del 25/12/2026): va ricostruito a mano' })
    }

    const { error: insErr } = await db.from('customers_extended').insert(copia.dati.cliente)
    if (insErr) return rispondi(500, { error: 'Ripristino non riuscito: ' + insErr.message })

    for (const v of copia.dati.customers || []) {
      const { error } = await db.from('customers').insert(v)
      if (error) console.warn('[restore-customer] customers:', error.message)
    }
    let compleanni = 0
    for (const m of copia.dati.birthday_messages || []) {
      const { error } = await db.from('birthday_messages').insert(m)
      if (error) console.warn('[restore-customer] birthday_messages:', error.message)
      else compleanni++
    }
    let cauzioni = 0
    const ids: string[] = copia.dati.cauzioni_ids || []
    if (ids.length > 0) {
      const { data: rimesse } = await db
        .from('cauzioni')
        .update({ cliente_id: customerId })
        .in('id', ids)
        .is('cliente_id', null)
        .select('id')
      cauzioni = rimesse?.length || 0
    }

    await db
      .from('elementi_eliminati')
      .update({ ripristinato_il: new Date().toISOString(), ripristinato_da: authUser?.email || null })
      .eq('id', copia.id)

    return rispondi(200, { ok: true, compleanni, cauzioni })
  } catch (e) {
    return rispondi(500, { error: (e as Error).message })
  }
}
