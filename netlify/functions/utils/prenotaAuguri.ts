/**
 * AUGURI DI COMPLEANNO: UNA SOLA VOLTA (16/12/2026).
 *
 * Alcuni clienti ricevevano due messaggi con due coppie di codici diversi,
 * tutti validi. Il cron leggeva "gia' inviato?", spediva e solo DOPO scriveva
 * in birthday_messages, senza guardare se la scrittura era riuscita: due giri
 * ravvicinati (o un ritentativo) spedivano due volte.
 * Qui la riga si scrive PRIMA: chi non riesce a prenderla non spedisce.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export type EsitoPrenotazione =
  | { esito: 'presa'; id: string }
  | { esito: 'gia_inviato' }
  | { esito: 'errore'; errore: string }

export async function prenotaAuguri(db: SupabaseClient, customerId: string, year: number): Promise<EsitoPrenotazione> {
  const { data, error } = await db
    .from('birthday_messages')
    .insert({ customer_id: customerId, year, sent_via: 'in_corso' })
    .select('id')
    .single()
  if (error?.code === '23505') return { esito: 'gia_inviato' }
  if (error || !data) return { esito: 'errore', errore: error?.message || 'riga non creata' }

  // Se nel database mancasse l'indice unico (cliente, anno) passerebbero
  // entrambe le righe: vince la piu' vecchia, l'altra si ritira.
  const { data: righe, error: errRighe } = await db
    .from('birthday_messages')
    .select('id')
    .eq('customer_id', customerId)
    .eq('year', year)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
  if (errRighe || !righe?.length) {
    await liberaAuguri(db, data.id)
    return { esito: 'errore', errore: errRighe?.message || 'riga non riletta' }
  }
  if (righe[0].id !== data.id) {
    await liberaAuguri(db, data.id)
    return { esito: 'gia_inviato' }
  }
  return { esito: 'presa', id: data.id }
}

/** Il messaggio NON e' partito di sicuro: il cliente torna "da inviare". */
export async function liberaAuguri(db: SupabaseClient, id: string): Promise<void> {
  const { error } = await db.from('birthday_messages').delete().eq('id', id)
  if (error) console.error('[auguri] prenotazione non liberata:', id, error.message)
}

/**
 * Stessa persona con due schede: stesso telefono, stesso compleanno E stesso
 * nome. Il telefono da solo non basta: due clienti diversi possono condividerlo.
 */
export function chiavePersona(c: { nome?: string | null; cognome?: string | null; telefono?: string | null }, nascita: Date): string {
  let tel = String(c.telefono || '').replace(/\D/g, '').replace(/^00/, '')
  if (tel.length === 10) tel = '39' + tel
  const nome = `${c.nome || ''} ${c.cognome || ''}`.toLowerCase().split(/\s+/).filter(Boolean).sort().join(' ')
  return `${tel}|${nascita.getFullYear()}-${nascita.getMonth() + 1}-${nascita.getDate()}|${nome}`
}
