import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { userHasRole } from './utils/adminRoles'

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

/**
 * 07/12/2026 — Elimina un iscritto al sito (account di accesso dr7.app).
 *
 * Silenzioso: nessuna email, nessun WhatsApp. L'eliminazione dall'API Auth di
 * Supabase non manda niente al cliente.
 *
 * Si toglie SOLO l'account di accesso. Restano: scheda cliente, prenotazioni,
 * fatture, contratti, prevendite (si ritrovano per email). Sono documenti
 * dell'azienda, non dell'account.
 *
 * Chi: direzione o developer. Un account dello staff (tabella admins) non si
 * elimina da qui: si passa da Operatori.
 */
const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin || event.headers.Origin)
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) }

  const { error: authErr, user } = await requireAuth(event)
  if (authErr) return authErr

  const callerEmail = (user?.email || '').toLowerCase()
  const [isDirezione, isDeveloper] = await Promise.all([
    userHasRole(callerEmail, 'direzione'),
    userHasRole(callerEmail, 'developer'),
  ])
  if (!isDirezione && !isDeveloper) {
    return { statusCode: 403, headers, body: JSON.stringify({ error: 'Solo la direzione puo\' eliminare un iscritto.' }) }
  }

  let body: { userId?: string } = {}
  try { body = JSON.parse(event.body || '{}') } catch {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Richiesta non valida' }) }
  }
  const userId = String(body.userId || '').trim()
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Iscritto non valido' }) }
  }

  const { data: trovato, error: errLettura } = await supabase.auth.admin.getUserById(userId)
  if (errLettura || !trovato?.user) {
    return { statusCode: 404, headers, body: JSON.stringify({ error: 'Iscritto non trovato (forse gia\' eliminato)' }) }
  }
  const email = (trovato.user.email || '').toLowerCase()
  if (email && email === callerEmail) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Non puoi eliminare il tuo account.' }) }
  }
  if (email) {
    const { data: staff } = await supabase.from('admins').select('id').ilike('email', email).limit(1)
    if (staff && staff.length) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'E\' un account dello staff: si gestisce da Operatori.' }) }
    }
  }

  const { error } = await supabase.auth.admin.deleteUser(userId)
  if (error) {
    console.error('[delete-site-user]', userId, error.message)
    return { statusCode: 500, headers, body: JSON.stringify({ error: `Eliminazione non riuscita: ${error.message}` }) }
  }
  console.log('[delete-site-user] eliminato', userId, email, 'da', callerEmail)
  return { statusCode: 200, headers, body: JSON.stringify({ success: true }) }
}

export { handler }
