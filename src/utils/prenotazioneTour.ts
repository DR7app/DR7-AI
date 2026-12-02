/**
 * Prenotazione TOUR = nessun contratto da firmare.
 *
 * 02/12/2026 (direzione): un tour Noleggio Terra (es. Ferrari con autista) e'
 * salvato come service_type 'car_rental', uguale a un noleggio. Al pagamento
 * del link Nexi partiva quindi il contratto con il cliente come "1° guidatore"
 * e poi il promemoria "contratto non firmato", ma nel tour il cliente e'
 * passeggero: guida l'autista. Al cliente servono solo conferma, link di
 * pagamento e fattura.
 *
 * Regola unica, letta dal sito admin e dalle Netlify Functions:
 * - Aria / Mare / Soggiorni (heli_rental, boat_rental, stay_rental): come prima;
 * - Terra: prenotazione nata da una partenza tour (booking_details.tour_departure_id,
 *   anche "Prenota corsa") CON AUTISTA. La spunta "Con autista" salva
 *   booking_details.con_autista; senza la chiave (tour creati prima del
 *   02/12/2026) vale con autista. Spunta tolta = il cliente guida = contratto.
 */
const SERVIZI_TOUR = ['heli_rental', 'boat_rental', 'stay_rental']

export interface PrenotazionePerTour {
    service_type?: string | null
    booking_details?: unknown
}

export function isPrenotazioneTour(b: PrenotazionePerTour | null | undefined): boolean {
    if (!b) return false
    if (SERVIZI_TOUR.includes(String(b.service_type || ''))) return true
    const d = (b.booking_details && typeof b.booking_details === 'object') ? b.booking_details as Record<string, unknown> : {}
    if (!d.tour_departure_id) return false
    return d.con_autista !== false
}
