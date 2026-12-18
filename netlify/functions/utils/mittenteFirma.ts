import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * 18/12/2026 (direzione): cartella "Inviati" nelle tab DR7 Trust e Contratti.
 * Il gestionale manda il token di chi e' collegato (src/utils/firmaMittente.ts);
 * qui si ricava l'email e si scrive su signature_requests.inviato_da_email.
 *
 * Mai bloccante: senza token (cron, sito, callback di pagamento) o prima della
 * migrazione 20261218_cartelle_firme la richiesta resta senza mittente.
 */
const cache = new Map<string, Promise<string | null>>()

export function emailMittente(supabase: SupabaseClient, headers: Record<string, string | undefined>): Promise<string | null> {
  const auth = headers.authorization || headers.Authorization || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!token || token.split('.').length !== 3) return Promise.resolve(null)
  let p = cache.get(token)
  if (!p) {
    p = supabase.auth.getUser(token)
      .then(({ data }) => (data?.user?.email || '').trim().toLowerCase() || null)
      .catch(() => null)
    cache.set(token, p)
    if (cache.size > 50) cache.delete(cache.keys().next().value as string)
  }
  return p
}

export async function segnaMittente(supabase: SupabaseClient, headers: Record<string, string | undefined>, requestId: string): Promise<void> {
  try {
    const email = await emailMittente(supabase, headers)
    if (!email) return
    const { error } = await supabase.from('signature_requests').update({ inviato_da_email: email }).eq('id', requestId)
    if (error) console.warn('[mittenteFirma] mittente non salvato:', error.message)
  } catch (e) {
    console.warn('[mittenteFirma] mittente non salvato:', e instanceof Error ? e.message : e)
  }
}
