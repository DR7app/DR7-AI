import { supabase } from '../supabaseClient'

/**
 * 17/12/2026 (direzione): gli operatori timbrano con un pulsante, l'ora la
 * mette il server. Le stesse regole di sequenza stanno nella funzione SQL
 * `timbra` (migrazione 20261217_timbratura_pulsanti.sql): qui servono solo ad
 * accendere i pulsanti giusti.
 */
/**
 * Chi puo' correggere gli orari a mano: solo questi account, non i tag di ruolo
 * (role:direzione lo avevano anche altri). Stesso elenco di
 * public.dr7_corregge_orari() nel database, che e' il controllo vero.
 */
const CORREGGONO_ORARI = new Set(['valerio@dr7.app', 'ilenia@dr7.app', 'ophe@dr7.app'])
export function puoCorreggereOrari(email: string | null | undefined): boolean {
    return CORREGGONO_ORARI.has((email || '').trim().toLowerCase())
}

export type TipoTimbratura = 'entrata' | 'pausa_inizio' | 'pausa_fine' | 'uscita'

export type StatoTimbratura = 'fuori' | 'lavoro' | 'pausa' | 'uscito'

export const ETICHETTA_TIMBRATURA: Record<TipoTimbratura, string> = {
    entrata: 'Entrata',
    pausa_inizio: 'Inizio pausa',
    pausa_fine: 'Fine pausa',
    uscita: 'Uscita',
}

/** Si contano le timbrature, non si guarda l'ora: l'orologio del telefono non conta. */
export function statoTimbratura(tipi: string[]): StatoTimbratura {
    const n = (t: TipoTimbratura) => tipi.filter(x => x === t).length
    if (n('uscita') > 0) return 'uscito'
    if (n('entrata') === 0) return 'fuori'
    return n('pausa_inizio') > n('pausa_fine') ? 'pausa' : 'lavoro'
}

export function timbraturePossibili(stato: StatoTimbratura): TipoTimbratura[] {
    if (stato === 'fuori') return ['entrata']
    if (stato === 'lavoro') return ['pausa_inizio', 'uscita']
    if (stato === 'pausa') return ['pausa_fine']
    return []
}

/**
 * Timbra adesso. Ritorna l'istante registrato dal server.
 * Se la migrazione non e' ancora stata eseguita (funzione assente) si inserisce
 * la riga SENZA orario: il database ci mette il suo now(), mai il telefono.
 */
export async function timbra(tipo: TipoTimbratura, operatoreId: string): Promise<string> {
    // 18/12/2026: se la direzione ha acceso "Timbratura in sede" si manda anche
    // la posizione; il controllo (WiFi e/o GPS) lo fa il database in timbra().
    const regole = await leggiRegoleTimbratura()
    const parametri: Record<string, unknown> = { p_tipo: tipo }
    if (regole) {
        const posizione = regole.modo === 'spento' || regole.modo === 'wifi' ? null : await posizioneAttuale()
        parametri.p_lat = posizione?.lat ?? null
        parametri.p_lng = posizione?.lng ?? null
        parametri.p_precisione = posizione?.precisione ?? null
    }
    const { data, error } = await supabase.rpc('timbra', parametri)
    if (!error) return String(data)
    if (error.code !== 'PGRST202' && error.code !== '42883') throw new Error(error.message)
    const { data: riga, error: errIns } = await supabase
        .from('timesheet_entries')
        .insert({ operatore_id: operatoreId, tipo })
        .select('timestamp')
        .single()
    if (errIns) throw new Error(errIns.message)
    return riga.timestamp as string
}

/**
 * 18/12/2026 (direzione): si timbra solo in sede. Regole in Centralina Pro >
 * Timbratura in sede, tabella timbratura_regole (migrazione
 * 20261218_timbratura_sede.sql). Il controllo vero e' nel database.
 */
export type ModoTimbraturaSede = 'spento' | 'wifi' | 'gps' | 'wifi_o_gps' | 'wifi_e_gps'

export const ETICHETTA_MODO_SEDE: Record<ModoTimbraturaSede, string> = {
    spento: 'Spento: si timbra da ovunque',
    wifi: 'Solo WiFi della sede',
    gps: 'Solo posizione GPS',
    wifi_o_gps: 'WiFi oppure GPS (basta uno dei due)',
    wifi_e_gps: 'WiFi e GPS insieme',
}

export interface ReteTimbratura { rete: string; nome?: string; aggiunta_il?: string }

export interface RegoleTimbratura {
    modo: ModoTimbraturaSede
    reti: ReteTimbratura[]
    sede_lat: number | null
    sede_lng: number | null
    raggio_m: number
}

/** null = migrazione non ancora eseguita: si timbra come prima. */
export async function leggiRegoleTimbratura(): Promise<RegoleTimbratura | null> {
    const { data, error } = await supabase
        .from('timbratura_regole')
        .select('modo, reti, sede_lat, sede_lng, raggio_m')
        .eq('id', 'main')
        .maybeSingle()
    if (error || !data) return null
    return {
        modo: (data.modo as ModoTimbraturaSede) || 'spento',
        reti: Array.isArray(data.reti) ? (data.reti as ReteTimbratura[]) : [],
        sede_lat: data.sede_lat ?? null,
        sede_lng: data.sede_lng ?? null,
        raggio_m: Number(data.raggio_m) || 10,
    }
}

export interface Posizione { lat: number; lng: number; precisione: number }

/** Posizione GPS fresca (mai quella in cache). null se negata o non disponibile. */
export function posizioneAttuale(timeoutMs = 15000): Promise<Posizione | null> {
    return new Promise(resolve => {
        if (typeof navigator === 'undefined' || !navigator.geolocation) { resolve(null); return }
        navigator.geolocation.getCurrentPosition(
            p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, precisione: p.coords.accuracy }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
        )
    })
}
