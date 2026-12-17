// 18/12/2026 (direzione): l'autista che consegna o ritira l'auto dal cliente
// deve uscire dalla sede PRIMA dell'orario del cliente. Il messaggio WhatsApp
// gli dice l'ora esatta di partenza: orario del cliente meno il tragitto in
// auto dalla sede (Google col traffico, se configurato; altrimenti OSRM o la
// stima) meno un margine. E le voci si chiamano consegna e ritiro, non
// "partenza" e "riconsegna o arrivo".

import { cercaLuoghi, risolviLuogo } from './luoghiDR7'
import { calcolaTratte } from './itinerario'
import { DR7_OFFICE_COORDS } from './dr7Distance'

/** Minuti di anticipo oltre al tragitto (parcheggio, chiavi, imprevisti). */
export const MARGINE_PARTENZA_MIN = 10

/** "09:00" meno tragitto e margine, arrotondato per difetto ai 5 minuti. */
export function oraPartenza(ora: string, minutiTragitto: number, margine = MARGINE_PARTENZA_MIN): string | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(ora || '').trim())
  if (!m || !Number.isFinite(minutiTragitto) || minutiTragitto < 0) return null
  let t = Number(m[1]) * 60 + Number(m[2]) - Math.round(minutiTragitto) - margine
  t = Math.floor(t / 5) * 5
  const prima = t < 0
  if (prima) t += 24 * 60
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}${prima ? ' del giorno prima' : ''}`
}

/** Minuti in auto dalla sede DR7 all'indirizzo, o null se l'indirizzo non si trova. */
export async function minutiDallaSede(indirizzo: string): Promise<number | null> {
  const testo = String(indirizzo || '').replace(/^[,\s]+|[,\s]+$/g, '')
  if (testo.length < 4) return null
  try {
    const primo = (await cercaLuoghi(testo, 1))[0]
    const luogo = primo ? await risolviLuogo(primo) : null
    if (!luogo) return null
    const [tratta] = await calcolaTratte([
      { id: 'sede', indirizzo: 'Sede DR7', lat: DR7_OFFICE_COORDS.lat, lon: DR7_OFFICE_COORDS.lon },
      { id: 'cliente', indirizzo: testo, lat: luogo.lat ?? undefined, lon: luogo.lon ?? undefined },
    ])
    return tratta ? tratta.minuti : null
  } catch {
    return null
  }
}

/**
 * Il messaggio del template "Notifica Autista — Uscita Straordinaria", usato
 * per una PRENOTAZIONE: le voci di partenza diventano di consegna, quelle di
 * riconsegna o arrivo diventano di ritiro, e sotto l'ora del cliente compare
 * l'ora di partenza dalla sede. Le righe che il template non ha restano come sono.
 */
export function vociConsegnaRitiro(msg: string, partenza: { consegna?: string | null; ritiro?: string | null }): string {
  const riga = (etichetta: string) => new RegExp(`^([ \\t]*(?:[•\\-*][ \\t]*)?)${etichetta}:[ \\t]*(.*)$`, 'm')
  const rinomina = (s: string, da: string, a: string) => s.replace(riga(da), (_, p, v) => `${p}${a}: ${v}`)
  const conPartenza = (s: string, da: string, a: string, ora?: string | null) =>
    s.replace(riga(da), (_, p, v) => (ora && String(v).trim() ? `${p}Partenza dalla sede: ${ora}\n` : '') + `${p}${a}: ${v}`)
  let s = msg
  s = rinomina(s, 'Data partenza', 'Data consegna')
  s = conPartenza(s, 'Ora partenza', 'Ora consegna', partenza.consegna)
  s = rinomina(s, 'Luogo partenza', 'Luogo consegna')
  s = rinomina(s, 'Indirizzo partenza', 'Indirizzo consegna')
  s = rinomina(s, 'Data riconsegna o arrivo', 'Data ritiro')
  s = conPartenza(s, 'Ora riconsegna o arrivo', 'Ora ritiro', partenza.ritiro)
  s = rinomina(s, 'Luogo riconsegna o arrivo', 'Luogo ritiro')
  s = rinomina(s, 'Indirizzo riconsegna o arrivo', 'Indirizzo ritiro')
  return s
}
