// 25/12/2026 (direzione): nei messaggi al cliente la cauzione con VEICOLO in
// garanzia diceva "Cauzione: €0". Con veicolo deve dire marca e modello del
// mezzo (presi dal libretto caricato nella prenotazione, booking_details.cauzione_veicolo).
// Copia identica in netlify/functions/utils/cauzioneVeicolo.ts.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function descriviCauzioneVeicolo(bd: any): string | null {
  if (!bd || typeof bd !== 'object') return null
  const cv = bd.cauzione_veicolo && typeof bd.cauzione_veicolo === 'object' ? bd.cauzione_veicolo : null
  const conVeicolo = bd.cauzione_auto === true || bd.depositOption === 'vehicle_deposit' || !!cv
  if (!conVeicolo) return null
  const mezzo = [cv?.brand, cv?.model].map(x => String(x || '').trim()).filter(Boolean).join(' ')
  const targa = String(cv?.targa || bd.cauzione_targa || '').trim().toUpperCase()
  if (!mezzo && !targa) return null
  if (!mezzo) return `Veicolo in garanzia (targa ${targa})`
  return `Veicolo in garanzia: ${mezzo}${targa ? ` (${targa})` : ''}`
}

// Testo della riga "Cauzione" dei messaggi: importo e/o veicolo in garanzia.
export function testoCauzione(importo: number, bd: unknown, testoImporto: (n: number) => string): string {
  const veicolo = descriviCauzioneVeicolo(bd)
  const soldi = importo > 0 ? testoImporto(importo) : null
  if (veicolo && soldi) return `${soldi} + ${veicolo}`
  return veicolo || soldi || '€0'
}
