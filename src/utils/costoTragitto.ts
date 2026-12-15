// Costo di consegna/ritiro a domicilio = km dall'ufficio × tariffa €/km della
// categoria (Centralina Pro).
//
// 15/12/2026 (direzione): il costo si calcolava solo scegliendo l'indirizzo.
// Cambiando dopo il veicolo (Exotic 6 €/km -> Supercar 3 €/km) restava quello
// vecchio: 10 km = 60 € invece di 30 €. Ora segue la tariffa, ma solo se il
// prezzo era quello calcolato: un prezzo scritto a mano non si tocca mai.

const centesimi = (n: number) => Math.round(n * 100)

export function costoTragitto(km: number, tariffa: number | null | undefined): number {
  return km > 0 && tariffa && tariffa > 0 ? centesimi(km * tariffa) / 100 : 0
}

/** true se `costo` e' esattamente quello calcolato con quella tariffa. */
export function eCostoCalcolato(costo: string | number, km: number, tariffa: number | null | undefined): boolean {
  const calcolato = costoTragitto(km, tariffa)
  return calcolato > 0 && centesimi(Number(costo) || 0) === centesimi(calcolato)
}

/** Nuovo costo da scrivere nel campo, o null se non va cambiato nulla. */
export function ricalcolaCosto(
  costo: string | number, km: number, tariffaUsata: number | null | undefined, tariffaNuova: number | null | undefined,
): string | null {
  if (!tariffaNuova || tariffaNuova === tariffaUsata) return null
  if (!eCostoCalcolato(costo, km, tariffaUsata)) return null
  return costoTragitto(km, tariffaNuova).toFixed(2)
}

/** Tariffa con cui e' stato salvato un preventivo. Quelli vecchi non la
 *  registrano: si ricava da costo/km solo se e' una tariffa della Centralina,
 *  altrimenti il prezzo era scritto a mano. */
export function tariffaSalvata(
  registrata: unknown, costo: number, km: number, tariffe: Record<string, number> | undefined,
): number | null {
  const r = Number(registrata)
  if (r > 0) return r
  return Object.values(tariffe || {}).find(t => eCostoCalcolato(costo, km, t)) ?? null
}
