/**
 * Carta usata per un pagamento -> scheda del cliente (15/12/2026).
 *
 * Prima ogni ramo di nexi-payment-callback salvava la carta per conto suo e
 * alcuni non lo facevano: estensione, integrazione, cauzione e prenotazione
 * gia' segnata pagata uscivano senza scriverla. Il tab Nexi mostrava la carta,
 * la scheda cliente diceva "non tokenizzata".
 *
 * La scheda si trova con l'id cliente (id della scheda o account del sito),
 * poi con l'email. MAI col telefono: due clienti possono avere lo stesso
 * numero e si addebiterebbe la persona sbagliata.
 */
import { applyTokenizedCardUpdate } from './nexiCards'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Riga = Record<string, any>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Id cliente di una prenotazione, dal piu' preciso. */
export function idsCliente(booking: Riga | null | undefined, txMeta?: Riga | null): string[] {
    const d = booking?.booking_details || {}
    return [d.customer?.customerId, d.customer?.id, d.customer_id, booking?.user_id, txMeta?.customer_id]
        .filter((v, i, a): v is string => typeof v === 'string' && UUID.test(v) && a.indexOf(v) === i)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function trovaScheda(supabase: any, ids: string[], email: string | null | undefined): Promise<{ id: string; metadata: Riga | null } | null> {
    for (const id of ids) {
        for (const colonna of ['id', 'user_id']) {
            const { data, error } = await supabase.from('customers_extended').select('id, metadata')
                .eq(colonna, id).order('updated_at', { ascending: false }).limit(1)
            if (error) throw new Error(error.message)
            if (data?.[0]) return data[0]
        }
    }
    const em = String(email || '').trim().toLowerCase()
    if (!em.includes('@')) return null
    // ilike senza caratteri jolly = confronto senza maiuscole/minuscole.
    const { data, error } = await supabase.from('customers_extended').select('id, metadata')
        .ilike('email', em.replace(/[\\%_]/g, '\\$&')).order('updated_at', { ascending: false }).limit(1)
    if (error) throw new Error(error.message)
    return data?.[0] || null
}

/** Scrive la carta sulla scheda. Ritorna l'id della scheda, o null se non trovata. */
export async function salvaCartaSuScheda(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase: any, ids: string[], email: string | null | undefined, carta: Riga,
): Promise<string | null> {
    const scheda = await trovaScheda(supabase, ids, email)
    if (!scheda) return null
    const { error } = await supabase.from('customers_extended').update({
        metadata: applyTokenizedCardUpdate(scheda.metadata, carta),
        updated_at: new Date().toISOString(),
    }).eq('id', scheda.id)
    if (error) throw new Error(error.message)
    return scheda.id
}
