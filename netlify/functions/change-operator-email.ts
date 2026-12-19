import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { userHasRole } from './utils/adminRoles'

/**
 * 19/12/2026 (direzione): l'email di un operatore si cambia dalla sua scheda
 * (Operatori > Testata operatore). E' l'email con cui accede, quindi si cambia
 * in tre posti insieme:
 *  - account di accesso (auth.users), gia' confermata: entra subito con la nuova;
 *  - admins (permessi e ruoli);
 *  - operatori_persone (orari, timbrature, buste paga).
 * La password resta quella di prima. Solo direzione o developer.
 *
 * Le email di direzione scritte nel codice (valerio, ilenia, ophe, salvatore)
 * non si cambiano da qui: perderebbero i ruoli fissi.
 */
const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

const EMAIL_FISSE = new Set(['valerio@dr7.app', 'ilenia@dr7.app', 'ophe@dr7.app', 'salvatore@dr7.app'])
const EMAIL_VALIDA = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

async function utenteAuthPerEmail(email: string): Promise<{ id: string } | null> {
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new Error(error.message)
    const u = data.users.find(x => (x.email || '').toLowerCase() === email)
    if (u) return { id: u.id }
    if (data.users.length < 1000) break
  }
  return null
}

const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin || event.headers.Origin)
  const risposta = (statusCode: number, body: unknown) => ({ statusCode, headers, body: JSON.stringify(body) })

  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return risposta(405, { error: 'Method Not Allowed' })

  const { error: authErr, user } = await requireAuth(event)
  if (authErr) return authErr
  const chiama = (user?.email || '').toLowerCase()
  if (!(await userHasRole(chiama, 'direzione')) && !(await userHasRole(chiama, 'developer'))) {
    return risposta(403, { error: 'Solo la direzione può cambiare l\'email di un operatore.' })
  }

  let body: { adminId?: string; email?: string } = {}
  try { body = JSON.parse(event.body || '{}') } catch { return risposta(400, { error: 'Richiesta non valida' }) }
  const adminId = String(body.adminId || '').trim()
  const nuova = String(body.email || '').trim().toLowerCase()
  if (!adminId) return risposta(400, { error: 'Operatore mancante' })
  if (!EMAIL_VALIDA.test(nuova)) return risposta(400, { error: 'Email non valida' })

  try {
    const { data: admin, error: errAdmin } = await supabase
      .from('admins').select('id, email, user_id').eq('id', adminId).maybeSingle()
    if (errAdmin) return risposta(500, { error: errAdmin.message })
    if (!admin) return risposta(404, { error: 'Operatore non trovato' })
    const vecchia = String(admin.email || '').trim().toLowerCase()
    if (vecchia === nuova) return risposta(200, { ok: true, invariata: true })
    if (EMAIL_FISSE.has(vecchia) || EMAIL_FISSE.has(nuova)) {
      return risposta(400, { error: 'Questa email è legata ai ruoli fissi della direzione: si cambia solo dal codice.' })
    }

    // La nuova email non deve essere gia' di un altro account o operatore.
    const { data: altri } = await supabase.from('admins').select('id').ilike('email', nuova).neq('id', adminId).limit(1)
    if (altri?.length) return risposta(409, { error: 'Questa email è già di un altro operatore.' })
    const giaUsata = await utenteAuthPerEmail(nuova)

    let userId: string | null = (admin as { user_id?: string | null }).user_id || null
    if (!userId && vecchia) userId = (await utenteAuthPerEmail(vecchia))?.id || null
    if (giaUsata && giaUsata.id !== userId) {
      return risposta(409, { error: 'Questa email è già usata da un altro account (anche cliente del sito).' })
    }

    // 1. Account di accesso. Se fallisce non si tocca nient'altro.
    if (userId) {
      const { error } = await supabase.auth.admin.updateUserById(userId, { email: nuova, email_confirm: true })
      if (error) return risposta(500, { error: 'Account di accesso non aggiornato: ' + error.message })
    }

    // 2. admins e 3. operatori_persone.
    const avvisi: string[] = []
    const { error: errA } = await supabase.from('admins').update({ email: nuova }).eq('id', adminId)
    if (errA) avvisi.push('permessi: ' + errA.message)
    const persone = userId
      ? await supabase.from('operatori_persone').update({ email: nuova }).eq('user_id', userId).select('id')
      : { data: [] as { id: string }[], error: null }
    if (persone.error) avvisi.push('orari: ' + persone.error.message)
    if (!persone.error && !persone.data?.length && vecchia) {
      const { error: errP } = await supabase.from('operatori_persone').update({ email: nuova }).ilike('email', vecchia)
      if (errP) avvisi.push('orari: ' + errP.message)
    }

    console.log('[change-operator-email]', { adminId, da: vecchia, a: nuova, da_parte_di: chiama, accesso: !!userId })
    return risposta(200, { ok: true, accesso: !!userId, avvisi })
  } catch (e) {
    return risposta(500, { error: e instanceof Error ? e.message : String(e) })
  }
}

export { handler }
