/**
 * 15/12/2026 (direzione): il sollecito chiede solo quello che e' gia' dovuto.
 * Le rate con scadenza futura sono nel residuo della prenotazione ma non vanno
 * reclamate. Usato dal bottone "Invia Sollecito" e da sollecito-pagamento-cron.
 *
 * Ritorna, per prenotazione, i centesimi delle rate non ancora scadute.
 * Lancia se la lettura fallisce: meglio nessun sollecito che l'importo sbagliato.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function rateNonScadute(supabase: any, bookingIds: string[], oggi: string): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (let i = 0; i < bookingIds.length; i += 50) {
    const ids = bookingIds.slice(i, i + 50)
    for (let da = 0; ; da += 1000) {
      const { data, error } = await supabase.from('booking_rate')
        .select('id, booking_id, importo_cents')
        .in('booking_id', ids).eq('stato', 'da_pagare').gt('scadenza', oggi)
        .order('id').range(da, da + 999)
      if (error) throw new Error('Rate non lette: ' + error.message)
      for (const r of (data || []) as { booking_id: string; importo_cents: number }[]) {
        out.set(r.booking_id, (out.get(r.booking_id) || 0) + r.importo_cents)
      }
      if (!data || data.length < 1000) break
    }
  }
  return out
}

/** Residuo del noleggio gia' dovuto: mai sotto zero. */
export const residuoDovuto = (residuoCents: number, nonScaduteCents = 0) => Math.max(0, residuoCents - nonScaduteCents)
