import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { funzioneFerma } from './utils/systemControl'
import { inviaAutorizzazione, inviaLinkCarta } from './utils/accontoRicorrenteCarta'

/**
 * Acconto ricorrente con addebito sulla carta (22/12/2026, direzione).
 * Body: { pianoId, azione: 'firma' | 'link_carta' }
 *  - firma: manda (o rimanda) l'autorizzazione all'addebito in firma;
 *  - link_carta: manda al dipendente il link per registrare / cambiare la carta.
 * Solo chi vede tutti gli acconti (stessa regola della tabella, letta col token).
 */
const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

export const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin || event.headers.Origin)
  const risposta = (statusCode: number, corpo: unknown) => ({ statusCode, headers, body: JSON.stringify(corpo) })
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return risposta(405, { error: 'Method Not Allowed' })

  const { error: authErr } = await requireAuth(event)
  if (authErr) return authErr

  let body: { pianoId?: string; azione?: string } = {}
  try { body = JSON.parse(event.body || '{}') } catch { /* sotto */ }
  const pianoId = String(body.pianoId || '')
  if (!/^[0-9a-f-]{36}$/i.test(pianoId)) return risposta(400, { error: 'pianoId mancante' })

  // Il piano si legge col token di chi chiama: se la RLS non glielo mostra, non puo' agire.
  const token = String(event.headers.authorization || event.headers.Authorization || '').replace(/^Bearer\s+/i, '')
  const anon = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || ''
  if (!anon) return risposta(500, { error: 'Configurazione Supabase mancante' })
  const utente = createClient(process.env.VITE_SUPABASE_URL!, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: visibile } = await utente.from('acconti_ricorrenti').select('id').eq('id', pianoId).maybeSingle()
  const { data: piano } = await supabase.from('acconti_ricorrenti').select('*').eq('id', pianoId).maybeSingle()
  if (!visibile || !piano) return risposta(404, { error: 'Piano non trovato' })
  if (piano.metodo !== 'carta') return risposta(400, { error: 'Il piano non e\' con addebito sulla carta' })
  if (piano.stato === 'annullato' || piano.stato === 'concluso') return risposta(400, { error: 'Piano chiuso' })

  try {
    if (body.azione === 'link_carta') {
      const ferma = await funzioneFerma('pagamenti_online')
      if (ferma) return risposta(503, { error: ferma })
      const out = await inviaLinkCarta(supabase, piano)
      return risposta(200, { success: true, ...out })
    }
    const requestId = await inviaAutorizzazione(supabase, piano)
    return risposta(200, { success: true, requestId })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[acconto-ricorrente-avvia]', pianoId, msg)
    await supabase.from('acconti_ricorrenti').update({ errore_avvio: msg.slice(0, 300) }).eq('id', pianoId)
    return risposta(500, { error: msg })
  }
}
