import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { registraRataPagata } from './utils/rate'
import { pianiSuConto } from '../../src/utils/ibanRate'

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

/**
 * PAGAMENTO A RATE su IBAN (15/12/2026): l'addebito lo fa la banca e al
 * gestionale non arriva nessuna conferma, quindi la rata la segna lo staff.
 * Stesso giro delle altre: importo pagato della prenotazione e fattura della
 * sola rata. Solo rate di un piano su conto: carta e link si segnano da soli.
 *
 * Body: { rataId }
 */
export const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin || event.headers.Origin)
  const risposta = (statusCode: number, corpo: unknown) => ({ statusCode, headers, body: JSON.stringify(corpo) })
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return risposta(405, { error: 'Method Not Allowed' })

  const { error: authErr } = await requireAuth(event)
  if (authErr) return authErr

  let rataId = ''
  try { rataId = String(JSON.parse(event.body || '{}').rataId || '') } catch { /* sotto */ }
  if (!/^[0-9a-f-]{36}$/i.test(rataId)) return risposta(400, { error: 'rataId mancante' })

  try {
    const { data: rata, error } = await supabase.from('booking_rate').select('id, piano_id').eq('id', rataId).maybeSingle()
    if (error) throw error
    if (!rata) return risposta(404, { error: 'Rata non trovata' })
    if (!(await pianiSuConto(supabase, [rata.piano_id])).size) return risposta(400, { error: 'La rata non e\' di un piano su IBAN' })
    const segnata = await registraRataPagata(supabase, rataId, { orderId: null, con: 'iban' })
    if (!segnata) return risposta(409, { error: 'Rata gia\' pagata o annullata' })
    return risposta(200, { success: true })
  } catch (e) {
    const msg = (e as { message?: string })?.message || String(e)
    console.error('[rata-incassata]', rataId, msg)
    return risposta(500, { error: msg })
  }
}
